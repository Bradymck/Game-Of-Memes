export { PROTOCOL_VERSION } from "./version";
export type { ProtocolVersion } from "./version";

export type { AssignableTo, MutuallyAssignable, Expect } from "./typeAssert";

export { CommandSchema, TargetRefSchema } from "./command";

export { MatchEventSchema, KeywordSchema, MatchEndReasonSchema } from "./event";

export {
  PhaseSchema,
  CardTypeSchema,
  ChosenTargetScopeSchema,
  EffectPrimitiveKindSchema,
  CardInstanceViewSchema,
  MinionViewSchema,
  ArtifactViewSchema,
  GraveyardCardViewSchema,
  SelfViewSchema,
  OpponentViewSchema,
  PlayerViewSchema,
} from "./view";

export {
  ClientMessageSchema,
  ClientMessageVersionOnlySchema,
} from "./clientMessage";
export type { ClientMessage } from "./clientMessage";

export {
  RejectedCodeSchema,
  ServerMessageSchema,
  SinceRequestSchema,
  ResyncRequestSchema,
} from "./serverMessage";
export type {
  RejectedCode,
  ServerMessage,
  EventsMessage,
  ResyncMessage,
  ResyncRequest,
  RejectedMessage,
  DuplicateMessage,
  ErrorMessage,
  WelcomeMessage,
  SinceRequest,
} from "./serverMessage";

export {
  ROOM_CODE_LENGTH,
  RoomCodeSchema,
  CreateLobbyResponseSchema,
  JoinLobbyRequestSchema,
  PendingDeckEntrySchema,
  DeckEntrySchema,
  deckEntryDefinitionId,
  LobbyStatusSchema,
  LobbySeatSchema,
  LobbyStateResponseSchema,
  ReadyRequestSchema,
  MatchTicketPayloadSchema,
  IdentityPayloadSchema,
  IDENTITY_MAX_WALLETS,
  WALLET_ADDRESS_PATTERN,
  ReadyResponseSchema,
  formatWsSubprotocol,
  parseWsSubprotocol,
} from "./lobby";
export type {
  CreateLobbyResponse,
  JoinLobbyRequest,
  PendingDeckEntry,
  DeckEntry,
  LobbyStatus,
  LobbySeat,
  LobbyStateResponse,
  ReadyRequest,
  MatchTicketPayload,
  IdentityPayload,
  ReadyResponse,
  ParsedWsSubprotocol,
} from "./lobby";

// --- Auth primitives (stage 4b1: moved here from `apps/match/src/auth`
// so the minting side, `apps/web/app/api/lobby/identity/route.ts`, and
// the verifying side, `apps/match`, share one implementation — see
// `auth/identity.ts`'s and `auth/webCrypto.ts`'s doc comments). ---

export {
  base64UrlEncode,
  base64UrlDecode,
  importHmacKey,
  signPayload,
  verifySignedPayload,
} from "./auth/webCrypto";
export type { VerifySignatureResult } from "./auth/webCrypto";

export {
  IDENTITY_AUD,
  IDENTITY_MAX_TTL_SECONDS,
  mintIdentity,
  verifyIdentity,
  extractBearerToken,
  verifyIdentityFromRequest,
} from "./auth/identity";
// Note: `identity.ts`'s own `IdentityPayload` interface is intentionally
// NOT re-exported under that name here — it is structurally identical to
// (and would collide with) `./lobby`'s `IdentityPayloadSchema`-derived
// `IdentityPayload` type already exported above; every function below
// that mentions `IdentityPayload` in its own module works with either.
export type {
  VerifyIdentityResult,
  IdentityAuthResult,
  IdentityAuthOk,
  IdentityAuthFail,
} from "./auth/identity";

export {
  TICKET_AUD,
  TICKET_MAX_TTL_SECONDS,
  mintTicket,
  verifyTicket,
  generateJti,
} from "./auth/ticket";
export type { TicketPayload, VerifyTicketResult } from "./auth/ticket";
