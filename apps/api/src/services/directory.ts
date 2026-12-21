import type { DirectoryStatus, DriftItem, SyncResult } from '@iam/contracts';
import type { Config } from '../config.ts';
import type { Directory, DirectoryGroup, DirectoryPerson } from '../directory.ts';
import { notFound } from '../errors.ts';
import type { KeycloakClient } from '../keycloak/client.ts';
import type { SyncRep, UserRep } from '../keycloak/types.ts';
import { allGroups } from '../provision/access.ts';
import { findLdapProvider } from '../provision/ldap.ts';
import type { GroupService } from './groups.ts';

const PAGE = 500;

export class DirectoryService {
  readonly #kc: KeycloakClient;
  readonly #directory: Directory;
  readonly #groups: GroupService;
  readonly #config: Config;

  constructor(kc: KeycloakClient, directory: Directory, groups: GroupService, config: Config) {
    this.#kc = kc;
    this.#directory = directory;
    this.#groups = groups;
    this.#config = config;
  }

  async status(): Promise<DirectoryStatus> {
    const provider = await findLdapProvider(this.#kc);
    const seconds = (key: string) => Number(provider?.config[key]?.[0] ?? -1);
    const base = {
      url: this.#config.ldap.url,
      baseDn: this.#config.ldap.baseDn,
      changedSyncSeconds: seconds('changedSyncPeriod'),
      fullSyncSeconds: seconds('fullSyncPeriod'),
    };
    try {
      const [latencyMs, people, groups] = await Promise.all([
        this.#directory.ping(),
        this.#directory.people(),
        this.#directory.groups(),
      ]);
      const [users, known] = await Promise.all([this.#federatedUsers(), allGroups(this.#kc)]);
      return {
        ...base,
        reachable: true,
        latencyMs,
        error: null,
        people: people.length,
        groups: groups.length,
        drift: findDrift(people, groups, users, known),
      };
    } catch (error) {
      return {
        ...base,
        reachable: false,
        latencyMs: null,
        error: error instanceof Error ? error.message : 'Unknown error',
        people: 0,
        groups: 0,
        drift: [],
      };
    }
  }

  async sync(): Promise<SyncResult> {
    const provider = await findLdapProvider(this.#kc);
    if (!provider) throw notFound('The directory connection');
    const users = await this.#kc.post<SyncRep>(`/user-storage/${provider.id}/sync`, undefined, {
      action: 'triggerFullSync',
    });
    const groups = await this.#groups.sync();
    return { users, groups };
  }

  async #federatedUsers(): Promise<UserRep[]> {
    const users: UserRep[] = [];
    for (let first = 0; ; first += PAGE) {
      const page = await this.#kc.get<UserRep[]>('/users', { first, max: PAGE, briefRepresentation: true });
      users.push(...page);
      if (page.length < PAGE) return users.filter((u) => u.federationLink);
    }
  }
}

/** Differences that synchronisation does not repair on its own and somebody should look at. */
export function findDrift(
  people: DirectoryPerson[],
  directoryGroups: DirectoryGroup[],
  users: Pick<UserRep, 'username' | 'enabled'>[],
  groups: { name: string; path: string }[],
): DriftItem[] {
  const drift: DriftItem[] = [];
  const byUid = new Map(people.map((p) => [p.uid.toLowerCase(), p]));
  const imported = new Set(users.map((u) => u.username.toLowerCase()));
  for (const user of users) {
    const person = byUid.get(user.username.toLowerCase());
    if (!person) {
      drift.push({
        kind: 'user-missing-in-directory',
        name: user.username,
        detail: 'Still known to Keycloak but no longer in the directory',
      });
    } else if (person.locked === user.enabled) {
      drift.push({
        kind: 'lock-mismatch',
        name: user.username,
        detail: person.locked
          ? 'Locked in the directory but enabled in Keycloak'
          : 'Disabled in Keycloak but can still sign in to the directory directly',
      });
    }
  }
  for (const person of people) {
    if (!imported.has(person.uid.toLowerCase())) {
      drift.push({
        kind: 'user-not-imported',
        name: person.uid,
        detail: 'Run a synchronisation to import it',
      });
    }
  }
  const known = new Set(groups.map((g) => g.name));
  const present = new Set(directoryGroups.map((g) => g.name));
  for (const group of directoryGroups) {
    if (!known.has(group.name)) {
      drift.push({
        kind: 'group-not-imported',
        name: group.name,
        detail: 'Run a synchronisation to import it',
      });
    }
  }
  for (const group of groups) {
    if (!present.has(group.name)) {
      drift.push({
        kind: 'group-missing-in-directory',
        name: group.path,
        detail:
          'Deleted from the directory but may still carry role grants. Delete it here if it is obsolete',
      });
    }
  }
  return drift;
}
