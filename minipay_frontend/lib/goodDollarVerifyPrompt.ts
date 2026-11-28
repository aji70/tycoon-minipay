"use client";

/**
 * Backend returns 403 { success: false, code: "GOODID_REQUIRED", message, verifyUrl }
 * when a play action hits the GoodDollar humanity gate. This helper detects that
 * shape and surfaces the Verify modal via a window event.
 *
 * When the play gate is open (admin open_to_all), we still suggest verification
 * with Verify now / Verify later instead of blocking create.
 */

export const GOODDOLLAR_VERIFY_EVENT = "tycoon:gooddollar-verify-required";

const VERIFY_LATER_SESSION_KEY = "tycoon:gd_verify_later";

export type GoodDollarVerifyMode = "required" | "suggested";

export interface GoodDollarVerifyDetail {
  verifyUrl: string;
  message?: string;
  /** required = must verify (hard gate). suggested = can continue without verifying. */
  mode?: GoodDollarVerifyMode;
}

export type GoodDollarVerifyChoice = "verify" | "later";

interface MaybeGoodIdError {
  status?: number;
  data?: { code?: string; message?: string; verifyUrl?: string };
  response?: { status?: number; data?: { code?: string; message?: string; verifyUrl?: string } };
  code?: string;
  verifyUrl?: string;
  message?: string;
}

type PendingChoice = {
  resolve: (choice: GoodDollarVerifyChoice) => void;
};

let pendingChoice: PendingChoice | null = null;

export function extractGoodDollarVerify(err: unknown): GoodDollarVerifyDetail | null {
  if (!err || typeof err !== "object") return null;
  const e = err as MaybeGoodIdError;
  const status = e.status ?? e.response?.status;
  const data = e.response?.data ?? e.data ?? null;
  const code = data?.code ?? e.code;
  if (status !== 403 || code !== "GOODID_REQUIRED") return null;
  const verifyUrl = data?.verifyUrl || e.verifyUrl || "https://goodid.gooddollar.org/";
  const message = data?.message || e.message;
  return { verifyUrl, message, mode: "required" };
}

export function promptGoodDollarVerify(detail: GoodDollarVerifyDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<GoodDollarVerifyDetail>(GOODDOLLAR_VERIFY_EVENT, {
      detail: { ...detail, mode: detail.mode ?? "required" },
    })
  );
}

/** Convenience: if the error is a GOODID_REQUIRED 403, open the modal and return true. */
export function handleGoodDollarVerifyError(err: unknown): boolean {
  const detail = extractGoodDollarVerify(err);
  if (!detail) return false;
  promptGoodDollarVerify(detail);
  return true;
}

/** Shape of GET /gooddollar/status used by create-game / Arena pre-checks. */
export type GoodDollarPlayStatus = {
  enabled?: boolean;
  verified?: boolean;
  play_gate_exempt?: boolean;
  /** Admin System Settings: open play without Face Verification. */
  play_open_to_all?: boolean;
  verifyUrl?: string;
  message?: string;
};

/**
 * True when create games / Arena may proceed without a hard Verify block.
 * Allowlisted ops wallets return play_gate_exempt; admin can set play_open_to_all.
 */
export function canCreateWithoutGoodDollar(gd: GoodDollarPlayStatus | null | undefined): boolean {
  if (!gd) return false;
  if (gd.enabled === false) return true;
  if (gd.play_open_to_all === true) return true;
  if (gd.verified === true) return true;
  if (gd.play_gate_exempt === true) return true;
  return false;
}

export function isGoodDollarVerifiedOrExempt(gd: GoodDollarPlayStatus | null | undefined): boolean {
  if (!gd) return true;
  if (gd.enabled === false) return true;
  if (gd.verified === true) return true;
  if (gd.play_gate_exempt === true) return true;
  return false;
}

export function hasSkippedGoodDollarVerifyThisSession(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(VERIFY_LATER_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

export function markGoodDollarVerifyLaterThisSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(VERIFY_LATER_SESSION_KEY, "1");
  } catch {
    /* ignore */
  }
}

/**
 * Open the modal in suggested mode and wait for Verify now / Verify later.
 */
export function promptGoodDollarVerifyChoice(
  detail: Omit<GoodDollarVerifyDetail, "mode"> & { mode?: "suggested" }
): Promise<GoodDollarVerifyChoice> {
  if (typeof window === "undefined") return Promise.resolve("later");
  return new Promise((resolve) => {
    pendingChoice?.resolve("later");
    pendingChoice = { resolve };
    promptGoodDollarVerify({
      ...detail,
      mode: "suggested",
      message:
        detail.message ||
        "Verify with GoodDollar to unlock citizen bonuses and help grow the G$ economy — or continue and verify later.",
    });
  });
}

/** Called by the modal when the user picks an action in suggested mode. */
export function resolveGoodDollarVerifyChoice(choice: GoodDollarVerifyChoice): void {
  const pending = pendingChoice;
  pendingChoice = null;
  pending?.resolve(choice);
}

/**
 * Pre-create gate:
 * - verified/exempt → continue
 * - hard gate on → required modal, abort
 * - gate open + unverified → soft Verify now / Verify later (once per session skip)
 *
 * @returns true if caller should continue creating; false if aborted (verify flow or hard block)
 */
export async function ensureGoodDollarForPlay(
  gd: GoodDollarPlayStatus | null | undefined
): Promise<boolean> {
  if (isGoodDollarVerifiedOrExempt(gd)) return true;

  if (!canCreateWithoutGoodDollar(gd)) {
    promptGoodDollarVerify({
      verifyUrl: gd?.verifyUrl || "https://goodid.gooddollar.org/",
      message: gd?.message || "Verify your humanity with GoodDollar to play.",
      mode: "required",
    });
    return false;
  }

  if (hasSkippedGoodDollarVerifyThisSession()) return true;

  const choice = await promptGoodDollarVerifyChoice({
    verifyUrl: gd?.verifyUrl || "https://goodid.gooddollar.org/",
    message:
      "You're not GoodDollar-verified yet. Verify now for citizen bonuses, or verify later and keep playing.",
  });

  if (choice === "later") {
    markGoodDollarVerifyLaterThisSession();
    return true;
  }
  // "verify" — modal starts Face Verify redirect; don't create mid-flow
  return false;
}
