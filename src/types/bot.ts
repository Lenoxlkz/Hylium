export type BotConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'waiting_pairing'
  | 'pairing_device'
  | 'connected'
  | 'error';

export interface BotDiagnostics {
  dbPath: string;
  exists: boolean;
  sizeBytes: number;
  writable: boolean;
  lastWriteError: string | null;
  authRegistered: boolean;
  commandsCount: number;
  logsCount: number;
}

export interface BotPublicStatus {
  status: BotConnectionStatus;
  pairingCode: string | null;
  phoneNumber: string | null;
  expiresAt: number | null;
  connectedAt: number | null;
  connectedUser: {
    id: string;
    name: string;
    phone: string;
  } | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  statusMessage: string;
  uptimeSeconds: number;
  runtime: {
    nodeVersion: string;
    platform: string;
    arch: string;
    memoryMb: number;
    pid: number;
  };
  diagnostics: BotDiagnostics;
}

export type BotCommandCategory =
  | 'perfil'
  | 'bot'
  | 'descargas'
  | 'utilidades'
  | 'moderacion'
  | 'general';

export interface BotCommandRecord {
  id: string;
  trigger: string;
  type: 'system' | 'custom';
  category: BotCommandCategory;
  description: string;
  response: string;
  matchMode: 'exact' | 'prefix';
  enabled: boolean;
  usageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface BotLogRecord {
  id: number;
  level: 'info' | 'command' | 'warn' | 'error';
  source: 'whatsapp' | 'panel' | 'system';
  command: string | null;
  sender: string | null;
  summary: string;
  latencyMs: number | null;
  createdAt: number;
}

export type GroupFilterMode = 'all_except_blocked' | 'only_allowed';

export interface BotGroupInfo {
  id: string;
  subject: string;
  participantsCount: number;
  isAdmin: boolean;
  isBotSuperAdmin: boolean;
  announce: boolean;
  restrict: boolean;
  creation?: number;
  allowed: boolean;
}

export interface BotGroupsResponse {
  success: boolean;
  connected: boolean;
  account: BotPublicStatus['connectedUser'];
  groups: BotGroupInfo[];
  updatedAt: number | null;
  groupFilterMode: GroupFilterMode;
  allowedGroups: string[];
  blockedGroups: string[];
  replyInGroups: boolean;
  replyOthers: boolean;
  settings?: BotSettings;
  error?: string;
}

export interface BotSettings {
  botName: string;
  prefix: '!' | '/';
  replySelf: boolean;
  replyOthers: boolean;
  replyInGroups: boolean;
  replyInPrivate: boolean;
  groupFilterMode: GroupFilterMode;
  allowedGroups: string[];
  blockedGroups: string[];
  autoReconnect: boolean;
  maxLogs: number;
  publicTunnelUrl: string;
}

export type ActiveTab = 'vincular' | 'comandos' | 'logs' | 'ajustes';
