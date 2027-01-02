import { Schema } from "effect";

export const agentPath = "/api/hermes-agents";
export const profileNames = ["default", "homelab"] as const;
export const Profile = Schema.Literals(profileNames);
export type Profile = typeof Profile.Type;

const SessionId = Schema.String.check(Schema.isUUID());
export const ProfileStatus = Schema.Struct({
  available: Schema.Boolean,
  backend: Schema.Literal("fixture"),
  profile: Profile,
});
export const Profiles = Schema.Array(ProfileStatus);
export const HistoryRequest = Schema.Struct({
  profile: Profile,
  sessionId: SessionId,
});
export const maxAgentText = 4000;
export const SendRequest = Schema.Struct({
  profile: Profile,
  requestId: SessionId,
  sessionId: Schema.NullOr(SessionId),
  text: Schema.NonEmptyString.check(Schema.isMaxLength(maxAgentText)),
});
export const Conversation = Schema.Struct({
  ...HistoryRequest.fields,
  turns: Schema.Array(
    Schema.Struct({ answer: Schema.String, question: Schema.String })
  ),
});
export type Conversation = typeof Conversation.Type;
export type SendRequest = typeof SendRequest.Type;
