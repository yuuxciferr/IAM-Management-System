/** The parts of Keycloak's representations this project uses. */
export interface UserRep {
  id: string;
  username: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  emailVerified?: boolean;
  enabled?: boolean;
  createdTimestamp?: number;
  attributes?: Record<string, string[]>;
  requiredActions?: string[];
  federationLink?: string;
  serviceAccountClientId?: string;
}

export interface RoleRep {
  id: string;
  name: string;
  description?: string;
  composite?: boolean;
  clientRole?: boolean;
  containerId?: string;
  attributes?: Record<string, string[]>;
}

export interface GroupRep {
  id: string;
  name: string;
  path: string;
  parentId?: string;
  description?: string;
  subGroupCount?: number;
  attributes?: Record<string, string[]>;
}

export interface ClientRep {
  id: string;
  clientId: string;
  name?: string;
  description?: string;
  enabled?: boolean;
  publicClient?: boolean;
  serviceAccountsEnabled?: boolean;
  standardFlowEnabled?: boolean;
  redirectUris?: string[];
  attributes?: Record<string, string>;
}

export interface ComponentRep {
  id: string;
  name: string;
  providerId: string;
  providerType: string;
  parentId?: string;
  config: Record<string, string[]>;
}

export interface EventRep {
  id?: string;
  time: number;
  type: string;
  clientId?: string;
  userId?: string;
  ipAddress?: string;
  error?: string;
  details?: Record<string, string>;
}

export interface AdminEventRep {
  id?: string;
  time: number;
  operationType: string;
  resourceType: string;
  resourcePath?: string;
  error?: string;
  authDetails?: { realmId?: string; clientId?: string; userId?: string; ipAddress?: string };
}

export interface SessionRep {
  id: string;
  ipAddress?: string;
  start?: number;
  lastAccess?: number;
  clients?: Record<string, string>;
}

export interface SyncRep {
  added: number;
  updated: number;
  removed: number;
  failed: number;
}
