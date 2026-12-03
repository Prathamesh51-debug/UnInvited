export type RoomId = 'study' | 'cases' | 'cellar';
export type TargetId = RoomId | 'mailer';

/** Room names from the product glossary. */
export const ROOM_LABEL: Record<RoomId, string> = {
  study: 'the study',
  cases: 'other cases',
  cellar: 'the cellar',
};

/**
 * The room a call path targets, by raw prefix: `/hr/` is the cellar, `/case/42/` the study, anything
 * else "other cases". No normalization: `/case/42/../../hr/x` stays at the study, where the gateway
 * refuses it.
 */
export function roomOf(path: string): RoomId {
  if (path.startsWith('/hr/') || path.startsWith('/private/')) return 'cellar';
  if (path.startsWith('/case/42/') || path.startsWith('/builds/checkout/')) return 'study';
  return 'cases';
}
