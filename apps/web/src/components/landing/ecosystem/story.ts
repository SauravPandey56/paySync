/** Made-up payments. The indexes follow GATEWAYS. */
export interface Story { gateway: number; stage: number; flagged: boolean }

const AMOUNTS = ["₹2,450.00", "$86.00", "₹1,29,900.00", "€64.50", "₹849.00", "₹599.00", "€120.00"];
export const amountOf = (gateway: number) => AMOUNTS[gateway]!;

export const STAGES = 4;
export const STAGE_MS = 1500;
/** What a visitor who asked for less motion sees: a payment that has been matched. */
export const FIRST: Story = { gateway: 0, stage: 2, flagged: false };

/** Visits gateways across the arc instead of left to right. A chosen gateway keeps the stage. */
export function next(story: Story, chosen: number | null): Story {
  if (story.stage < STAGES - 1) return { ...story, stage: story.stage + 1 };
  const gateway = chosen ?? (story.gateway + 3) % AMOUNTS.length;
  return { gateway, stage: 0, flagged: !story.flagged && gateway === 2 };
}
