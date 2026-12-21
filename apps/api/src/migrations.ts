export interface Migration {
  id: number;
  name: string;
  sql: string;
}

/** Append only. Never edit a migration that has shipped: add a new one. */
export const MIGRATIONS: Migration[] = [
  {
    id: 1,
    name: 'console sessions',
    sql: `
      CREATE TABLE console_session (
        -- SHA-256 of the cookie value, so a leaked table cannot be used to sign in.
        id_hash            bytea PRIMARY KEY,
        user_id            uuid NOT NULL,
        idp_session_id     text NOT NULL,
        -- AES-256-GCM encrypted token set.
        tokens             bytea NOT NULL,
        token_issued_at    timestamptz NOT NULL,
        token_expires_at   timestamptz NOT NULL,
        created_at         timestamptz NOT NULL DEFAULT now(),
        expires_at         timestamptz NOT NULL
      );
      CREATE INDEX console_session_idp ON console_session (idp_session_id);
      CREATE INDEX console_session_user ON console_session (user_id);
      CREATE INDEX console_session_expiry ON console_session (expires_at);
      GRANT SELECT, INSERT, UPDATE, DELETE ON console_session TO iam_app;
    `,
  },
  {
    id: 2,
    name: 'append-only audit log',
    sql: `
      CREATE TABLE audit_log (
        id           bigint PRIMARY KEY,
        at           timestamptz NOT NULL,
        actor_id     text,
        actor_name   text NOT NULL,
        action       text NOT NULL,
        target_type  text NOT NULL,
        target_id    text,
        target_name  text,
        outcome      text NOT NULL CHECK (outcome IN ('success', 'failure', 'denied')),
        detail       jsonb NOT NULL DEFAULT '{}',
        ip           text,
        request_id   text NOT NULL,
        prev_hash    bytea NOT NULL,
        hash         bytea NOT NULL
      );
      CREATE INDEX audit_log_target ON audit_log (target_type, target_id);

      CREATE FUNCTION audit_row_hash(r audit_log) RETURNS bytea
        LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
          SELECT sha256(r.prev_hash || convert_to(jsonb_build_array(
            r.id, extract(epoch FROM r.at), r.actor_id, r.actor_name, r.action, r.target_type,
            r.target_id, r.target_name, r.outcome, r.detail, r.ip, r.request_id
          )::text, 'UTF8'))
        $$;

      -- Numbering, time and hashes are assigned here so the application cannot choose them.
      CREATE FUNCTION audit_seal() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
        DECLARE last audit_log;
        BEGIN
          PERFORM pg_advisory_xact_lock(7201);
          SELECT * INTO last FROM audit_log ORDER BY id DESC LIMIT 1;
          NEW.id := coalesce(last.id, 0) + 1;
          NEW.at := clock_timestamp();
          NEW.prev_hash := coalesce(last.hash, sha256('iam'::bytea));
          NEW.hash := audit_row_hash(NEW);
          RETURN NEW;
        END $$;
      CREATE TRIGGER audit_seal BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_seal();

      CREATE FUNCTION audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'the audit log is append-only'; END $$;
      CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log
        FOR EACH STATEMENT EXECUTE FUNCTION audit_immutable();

      -- Recomputes the whole chain. Returns the first entry that does not match, if any.
      CREATE FUNCTION audit_verify() RETURNS TABLE (entries bigint, broken_at bigint)
        LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
          WITH chain AS (
            SELECT a.id,
                   a.hash = audit_row_hash(a)
                   AND a.prev_hash = coalesce(lag(a.hash) OVER w, sha256('iam'::bytea))
                   AND a.id = coalesce(lag(a.id) OVER w, 0) + 1 AS intact
            FROM audit_log a WINDOW w AS (ORDER BY a.id)
          )
          SELECT count(*), min(id) FILTER (WHERE NOT intact) FROM chain
        $$;

      GRANT SELECT ON audit_log TO iam_app;
      GRANT INSERT (actor_id, actor_name, action, target_type, target_id, target_name, outcome, detail, ip, request_id)
        ON audit_log TO iam_app;
    `,
  },
  {
    id: 3,
    name: 'identity provider activity',
    sql: `
      CREATE TABLE activity (
        id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        event_id   text NOT NULL UNIQUE,
        at         timestamptz NOT NULL,
        kind       text NOT NULL CHECK (kind IN ('sign-in', 'admin')),
        type       text NOT NULL,
        username   text,
        user_id    text,
        client_id  text,
        ip         text,
        error      text,
        detail     jsonb NOT NULL DEFAULT '{}'
      );
      CREATE INDEX activity_at ON activity (kind, at DESC);
      CREATE INDEX activity_failures ON activity (at DESC) WHERE error IS NOT NULL;

      -- The application can add activity but only this function removes it, and only when it is old.
      CREATE FUNCTION activity_purge() RETURNS void
        LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
          DELETE FROM activity WHERE at < now() - interval '365 days'
        $$;

      GRANT SELECT, INSERT ON activity TO iam_app;
    `,
  },
];
