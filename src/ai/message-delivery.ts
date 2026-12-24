export const MAX_TEXT_DELIVERIES_PER_TURN = 10;

export interface MessageDeliveryState {
  attemptedKeys: Set<string>;
  delivered: Array<{ messageId: number; text: string }>;
  stopped?: boolean;
}

export function createMessageDeliveryState(): MessageDeliveryState {
  return { attemptedKeys: new Set(), delivered: [] };
}
