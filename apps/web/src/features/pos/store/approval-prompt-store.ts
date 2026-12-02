import type { PreparedDisposition, SensitiveActionCode, SensitiveActionContext } from '@rbp/types';
import { create } from 'zustand';

/**
 * A-366: removing or cutting a saved item, or cancelling a saved order, on one screen: what
 * happens to food the kitchen has (only then), why, and the PIN last, which finishes it.
 */
export interface ApprovalRequest {
  action: SensitiveActionCode;
  /** e.g. "Remove Egg Kottu Roti". */
  title: string;
  /** e.g. "MAIN-000107 · Egg Kottu Roti". */
  summary?: string;
  change?: { before: string; after: string };
  /** Food the kitchen already has: ask what happens to it (SCN-004). */
  kitchen?: { name: string; quantity: number; scope: 'item' | 'order' };
}

export interface ApprovalResult {
  verification: SensitiveActionContext;
  disposition?: PreparedDisposition;
  /** STAFF_MEAL: who ate it; absent = the approving employee. */
  staffMealEmployeeId?: string;
}

interface ApprovalPromptState {
  /** `seq` starts each one fresh. */
  prompt: (ApprovalRequest & { seq: number; resolve: (r: ApprovalResult | null) => void }) | null;
  ask: (request: ApprovalRequest) => Promise<ApprovalResult | null>;
  settle: (result: ApprovalResult | null) => void;
}

let seq = 0;

export const useApprovalPromptStore = create<ApprovalPromptState>()((set, get) => ({
  prompt: null,
  ask: (request) => new Promise((resolve) => set({ prompt: { ...request, seq: ++seq, resolve } })),
  settle: (result) => {
    get().prompt?.resolve(result);
    set({ prompt: null });
  },
}));
