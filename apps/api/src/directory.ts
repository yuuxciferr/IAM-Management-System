import { readFileSync } from 'node:fs';
import {
  Attribute,
  Change,
  Client,
  InvalidCredentialsError,
  NoSuchAttributeError,
  NoSuchObjectError,
} from 'ldapts';
import { type Config, secret } from './config.ts';
import { conflict, HttpError, upstream } from './errors.ts';

/** RFC 3112 / ppolicy value for "locked until an administrator unlocks it". */
const PERMANENT_LOCK = '000001010000Z';
const PLACEHOLDER = 'cn=empty-membership-placeholder';

export interface DirectoryPerson {
  uid: string;
  dn: string;
  locked: boolean;
}

export interface DirectoryGroup {
  name: string;
  dn: string;
}

/**
 * Direct access to OpenLDAP for the two things Keycloak cannot do: own the group structure and lock
 * an account for applications that bind to the directory without going through single sign-on.
 */
export class Directory {
  readonly #config: Config['ldap'];
  readonly #password: string;

  constructor(config: Config) {
    this.#config = config.ldap;
    this.#password = secret('ldap_console_password');
  }

  /** `name` must already be validated against the slug pattern, which needs no DN escaping. */
  groupDn(name: string): string {
    return `cn=${name},ou=groups,${this.#config.baseDn}`;
  }

  ping(): Promise<number> {
    const started = performance.now();
    return this.#connected(async (client) => {
      await client.search(this.#config.baseDn, { scope: 'base', attributes: ['dc'] });
      return Math.round(performance.now() - started);
    });
  }

  people(): Promise<DirectoryPerson[]> {
    return this.#connected(async (client) => {
      const { searchEntries } = await client.search(`ou=people,${this.#config.baseDn}`, {
        scope: 'one',
        filter: '(objectClass=inetOrgPerson)',
        attributes: ['uid', 'pwdAccountLockedTime'],
        paged: { pageSize: 500 },
      });
      return searchEntries.map((entry) => ({
        uid: String(entry.uid),
        dn: entry.dn,
        locked: entry.pwdAccountLockedTime === PERMANENT_LOCK,
      }));
    });
  }

  groups(): Promise<DirectoryGroup[]> {
    return this.#connected(async (client) => {
      const { searchEntries } = await client.search(`ou=groups,${this.#config.baseDn}`, {
        scope: 'one',
        filter: '(objectClass=groupOfNames)',
        attributes: ['cn'],
        paged: { pageSize: 500 },
      });
      return searchEntries.map((entry) => ({ name: String(entry.cn), dn: entry.dn }));
    });
  }

  createGroup(name: string, description: string, parent: string | null): Promise<void> {
    return this.#connected(async (client) => {
      const dn = this.groupDn(name);
      await client.add(dn, {
        objectClass: 'groupOfNames',
        cn: name,
        // groupOfNames needs at least one member. Keycloak uses and hides the same placeholder.
        member: PLACEHOLDER,
        ...(description ? { description } : {}),
      });
      if (!parent) return;
      try {
        await client.modify(
          this.groupDn(parent),
          new Change({ operation: 'add', modification: new Attribute({ type: 'member', values: [dn] }) }),
        );
      } catch (error) {
        await client.del(dn).catch(() => {});
        throw error;
      }
    });
  }

  describeGroup(name: string, description: string): Promise<void> {
    return this.#connected((client) =>
      client.modify(
        this.groupDn(name),
        new Change({
          operation: 'replace',
          modification: new Attribute({ type: 'description', values: description ? [description] : [] }),
        }),
      ),
    );
  }

  /** Already gone counts as success, so a half-finished deletion can be repeated. */
  deleteGroup(name: string): Promise<void> {
    return this.#connected(async (client) => {
      try {
        await client.del(this.groupDn(name));
      } catch (error) {
        if (!(error instanceof NoSuchObjectError)) throw error;
      }
    });
  }

  setLocked(dn: string, locked: boolean): Promise<void> {
    return this.#connected(async (client) => {
      const modification = new Attribute({
        type: 'pwdAccountLockedTime',
        values: locked ? [PERMANENT_LOCK] : [],
      });
      try {
        await client.modify(dn, new Change({ operation: 'replace', modification }));
      } catch (error) {
        if (!(error instanceof NoSuchAttributeError)) throw error;
      }
    });
  }

  async #connected<T>(work: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({
      url: this.#config.url,
      connectTimeout: 5000,
      timeout: 10_000,
      tlsOptions: { ca: [readFileSync(this.#config.caFile)], minVersion: 'TLSv1.2' },
    });
    try {
      await client.bind(`cn=console,ou=services,${this.#config.baseDn}`, this.#password);
      return await work(client);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      const code = (error as { code?: number | string }).code;
      if (code === 68) throw conflict('The directory already has an entry with this name');
      const message =
        error instanceof InvalidCredentialsError
          ? 'The directory refused the console account'
          : 'The directory could not complete the request';
      throw Object.assign(upstream(message), { cause: error });
    } finally {
      await client.unbind().catch(() => {});
    }
  }
}
