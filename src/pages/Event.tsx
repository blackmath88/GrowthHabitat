/* ==========================================================================
   Growth Habitat — Event Page (Microsoft AI Tour Zurich 2026)
   Focused, mobile-first event sprint:
     1. Anchor card  — mindset + positioning (with copy-to-clipboard)
     2. Quick form   — log a conversation in under a minute, save-on-submit
     3. Live overview + Markdown brief export
   Form-only fields (understood_value, followup_urgency, event tag, market
   pull) ride along inside the conversation.notes field as `[key:value]`
   prefixes — same encoding the existing ConversationForm uses for market
   pull. No schema migration.
   ========================================================================== */

import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  AutosaveScore,
  Btn,
  Card,
  CheckboxRow,
  Eyebrow,
  SectionHeader,
  SegmentedSelect,
  Stat,
} from "../components/Primitives";
import { Page } from "../components/Shell";
import {
  useConversations,
  useCurrentHypothesis,
  useDirections,
} from "../lib/store";
import type { Conversation, Direction, Hypothesis } from "../types/entities";

// ---------- Constants ---------------------------------------------------

const EVENT_TAG = "microsoft-ai-tour-zurich-2026";
const EVENT_TITLE = "Microsoft AI Tour Zurich 2026";

const MINDSET =
  "I am not here to beg for a job. I am here to observe, connect, and discover where my experience fits next.";

const POSITIONING =
  "I work in M365 adoption and change at the University of Basel, and I'm exploring where that experience fits next in AI adoption and workforce transformation.";

const DIRECTION_BUTTONS = [
  "Microsoft Partner Ecosystem",
  "AI Adoption Consulting",
  "Public Sector / Education AI",
  "Corporate AI Enablement",
];

// Maps the human-friendly button labels to the actual seed direction names
// in the data. "Public Sector / Education AI" is a combined framing in the
// UI but maps to the existing "Public Sector AI Transformation" seed
// direction so the brief's "Directions tested today" count works.
const DIRECTION_LABEL_TO_SEED_NAME: Record<string, string> = {
  "Microsoft Partner Ecosystem": "Microsoft Partner Ecosystem",
  "AI Adoption Consulting": "AI Adoption Consulting",
  "Public Sector / Education AI": "Public Sector AI Transformation",
  "Corporate AI Enablement": "Corporate AI Enablement",
};

const UNCLEAR_LABEL = "Unclear";

const MARKET_PULL_SIGNALS = [
  {
    key: "asked_for_followup",
    label: "Asked for a follow-up",
    helper: "They want another conversation",
  },
  {
    key: "asked_for_artifact",
    label: "Asked for an artifact",
    helper: "Deck, doc, framework — they want something tangible",
  },
  {
    key: "introduced_me",
    label: "Introduced me to someone",
    helper: "Network signal — they want to share you",
  },
  {
    key: "named_role_or_problem",
    label: "Named a role or specific problem you'd fit",
    helper: "They mapped you to a real opening",
  },
  {
    key: "asked_about_availability",
    label: "Asked about your availability",
    helper: "Direct interest in working together",
  },
  {
    key: "no_pull_yet",
    label: "No pull yet",
    helper: "Honest — nice talk, no traction",
  },
];

const LLM_ANALYSIS_PROMPT = `You are reviewing today's conversation log from Microsoft AI Tour Zurich. The person logging is exploring where their experience in M365 adoption, change management, and governance fits next in AI workforce transformation.

Read the conversations below and:
1. Identify the strongest signal (highest energy gain combined with concrete market pull). Quote the language verbatim.
2. Surface contradictions vs. the current hypothesis stated above.
3. Name the directions that look most alive vs. the ones that quietly went silent today.
4. Suggest the single highest-leverage 7-day next step — one concrete action, not a list.

Return ≤200 words. Be direct. Avoid generic encouragement.`;

// ---------- Notes prefix helpers ----------------------------------------
//
// We piggyback on conversation.notes to store form-only fields as
// `[key:value]` prefixes. The existing ConversationForm already does this
// for market_pull, so we extend the pattern. Order in notes is:
//   [event:...] [understood_value:...] [followup_urgency:...] [market_pull:...] free text

function parseTag(notes: string | undefined, tag: string): string {
  if (!notes) return "";
  const m = notes.match(new RegExp(`\\[${tag}:([^\\]]*)\\]`));
  return m ? m[1] : "";
}

function parseMarketPull(notes: string | undefined): string[] {
  if (!notes) return [];
  const m = notes.match(/\[market_pull:([^\]]*)\]/);
  return m ? m[1].split(",").filter(Boolean) : [];
}

function isEventConversation(c: Conversation): boolean {
  return !!c.notes && c.notes.includes(`[event:${EVENT_TAG}]`);
}

function todayYMD(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---------- Form state --------------------------------------------------

type UnderstoodValue = "yes" | "no" | "unclear";
type HardProblemFit = "yes" | "maybe" | "no";
type FollowupUrgency = "today" | "48h" | "later" | "none";

interface FormState {
  person: string;
  role: string;
  directionLabel: string;
  energyBefore: number | undefined;
  energyAfter: number | undefined;
  understoodValue: UnderstoodValue | undefined;
  hardProblemFit: HardProblemFit | undefined;
  marketPull: string[];
  keyQuote: string;
  followUpAction: string;
  followUpUrgency: FollowupUrgency | undefined;
}

const EMPTY_FORM: FormState = {
  person: "",
  role: "",
  directionLabel: "",
  energyBefore: undefined,
  energyAfter: undefined,
  understoodValue: undefined,
  hardProblemFit: undefined,
  marketPull: [],
  keyQuote: "",
  followUpAction: "",
  followUpUrgency: undefined,
};

// ==========================================================================
// Page
// ==========================================================================

const UNDO_WINDOW_MS = 5000;

export default function EventPage() {
  const { conversations, add, remove } = useConversations();
  const { directions } = useDirections();
  const { current: hypothesis } = useCurrentHypothesis();

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle"
  );
  const [toast, setToast] = useState<{
    message: string;
    undoId?: string;
  } | null>(null);
  const toastTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, []);

  const today = todayYMD();

  const eventToday = useMemo(
    () =>
      conversations.filter(
        (c) => c.date === today && isEventConversation(c)
      ),
    [conversations, today]
  );

  // ---------- Stats ----------
  const count = eventToday.length;

  const gains = eventToday
    .filter(
      (c) =>
        typeof c.energyBefore === "number" && typeof c.energyAfter === "number"
    )
    .map((c) => (c.energyAfter as number) - (c.energyBefore as number));

  const avgGainLabel =
    gains.length > 0
      ? (gains.reduce((a, b) => a + b, 0) / gains.length).toFixed(1)
      : "—";

  const followups48h = eventToday.filter((c) => {
    const u = parseTag(c.notes, "followup_urgency");
    return u === "today" || u === "48h";
  }).length;

  // ---------- Handlers ----------

  const copyPositioning = async () => {
    const showResult = (state: "copied" | "failed") => {
      setCopyState(state);
      window.setTimeout(() => setCopyState("idle"), 1500);
    };
    // Prefer the modern API; fall back to a hidden textarea for insecure
    // contexts (LAN dev server over plain HTTP, older mobile browsers).
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(POSITIONING);
        showResult("copied");
        return;
      } catch {
        // Fall through to legacy path.
      }
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = POSITIONING;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      showResult(ok ? "copied" : "failed");
    } catch {
      showResult("failed");
    }
  };

  const toggleMarketPull = (key: string) =>
    setForm((f) => ({
      ...f,
      marketPull: f.marketPull.includes(key)
        ? f.marketPull.filter((k) => k !== key)
        : [...f.marketPull, key],
    }));

  const dismissToast = () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast(null);
  };

  const handleSave = () => {
    const seedName = DIRECTION_LABEL_TO_SEED_NAME[form.directionLabel];
    const matchedDirection = seedName
      ? directions.find((d) => d.name === seedName)
      : undefined;

    const tagSegments: string[] = [`[event:${EVENT_TAG}]`];
    if (form.understoodValue) {
      tagSegments.push(`[understood_value:${form.understoodValue}]`);
    }
    if (form.followUpUrgency) {
      tagSegments.push(`[followup_urgency:${form.followUpUrgency}]`);
    }
    if (form.marketPull.length > 0) {
      tagSegments.push(`[market_pull:${form.marketPull.join(",")}]`);
    }
    const notes = tagSegments.join(" ") + " ";

    const created = add({
      person: form.person.trim(),
      organization: "",
      role: form.role.trim(),
      relatedDirectionId: matchedDirection?.id,
      date: today,
      energyBefore: form.energyBefore,
      energyAfter: form.energyAfter,
      admirationScore: undefined,
      learningPotentialScore: undefined,
      recognitionScore: undefined,
      autonomyScore: undefined,
      marketPullScore: undefined,
      trustSignal: undefined,
      evidenceStrength: "medium",
      taggedEnergyGains: [],
      taggedEnergyDrains: [],
      workWithOnHardProblem: form.hardProblemFit,
      keyInsight: form.keyQuote.trim(),
      notes,
      followUpAction: form.followUpAction.trim(),
    });

    const newCount = count + 1;
    setForm(EMPTY_FORM);
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({
      message: `Saved. ${newCount} conversations today.`,
      undoId: created.id,
    });
    toastTimer.current = window.setTimeout(
      () => setToast(null),
      UNDO_WINDOW_MS
    );
  };

  const handleUndoSave = () => {
    if (!toast?.undoId) return;
    remove(toast.undoId);
    dismissToast();
  };

  const handleExport = () => {
    const md = buildBriefMarkdown(eventToday, directions, hypothesis);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ai-tour-zurich-brief-${today}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // ---------- Render ----------

  return (
    <Page crumbs={["Career discovery", "Event"]}>
      {toast && (
        <Toast
          message={toast.message}
          action={
            toast.undoId
              ? { label: "Undo", onClick: handleUndoSave }
              : undefined
          }
        />
      )}

      <SectionHeader
        eyebrow="Today · sprint"
        title={EVENT_TITLE}
        subtitle="Observe, connect, and discover where your experience fits next. Log each conversation within an hour — memory edits the data."
      />

      {/* ===================== 1. Anchor card ===================== */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: 16,
          marginBottom: 32,
        }}
      >
        <Card>
          <Eyebrow>Today's mindset</Eyebrow>
          <p
            style={{
              fontFamily: "var(--gh-italic)",
              fontStyle: "italic",
              fontSize: 18,
              lineHeight: 1.45,
              letterSpacing: "-0.005em",
              marginTop: 12,
              color: "var(--gh-ink)",
            }}
          >
            "{MINDSET}"
          </p>
        </Card>
        <Card>
          <Eyebrow>Say this</Eyebrow>
          <p
            style={{
              fontSize: 15,
              lineHeight: 1.55,
              marginTop: 12,
              color: "var(--gh-ink-soft)",
            }}
          >
            {POSITIONING}
          </p>
          <Btn
            variant="primary"
            onClick={copyPositioning}
            style={{ marginTop: 16, minHeight: 44 }}
          >
            {copyState === "copied"
              ? "Copied"
              : copyState === "failed"
              ? "Couldn't copy — long-press the text"
              : "Copy positioning"}
          </Btn>
        </Card>
      </div>

      {/* ===================== 2. Quick form ===================== */}
      <Card style={{ padding: 20, marginBottom: 32 }}>
        <Eyebrow>Log talk</Eyebrow>
        <h3
          style={{
            marginTop: 8,
            marginBottom: 6,
            fontSize: 20,
            fontWeight: 700,
            letterSpacing: "-0.015em",
            color: "var(--gh-ink)",
          }}
        >
          Quick conversation log
        </h3>
        <p
          style={{
            fontSize: 13,
            color: "var(--gh-muted)",
            lineHeight: 1.5,
            marginBottom: 24,
          }}
        >
          Save in under a minute. Score and detail the rest tonight in the
          regular Talks page.
        </p>

        <div style={{ display: "grid", gap: 20 }}>
          <Field label="Person / company">
            <input
              className="gh-input"
              value={form.person}
              onChange={(e) =>
                setForm((f) => ({ ...f, person: e.target.value }))
              }
              placeholder="e.g. Anna at Microsoft"
              style={MOBILE_INPUT_STYLE}
              aria-label="Person or company"
            />
          </Field>

          <Field label="Role" helper="Optional">
            <input
              className="gh-input"
              value={form.role}
              onChange={(e) =>
                setForm((f) => ({ ...f, role: e.target.value }))
              }
              placeholder="e.g. Modern Work Lead"
              style={MOBILE_INPUT_STYLE}
              aria-label="Role"
            />
          </Field>

          <Field label="Related direction">
            <DirectionPicker
              value={form.directionLabel}
              onChange={(v) =>
                setForm((f) => ({ ...f, directionLabel: v }))
              }
            />
          </Field>

          <Field
            label="Energy before"
            helper="1 = drained · 5 = neutral · 10 = energized"
          >
            <AutosaveScore
              value={form.energyBefore}
              onSave={(v) =>
                setForm((f) => ({ ...f, energyBefore: v }))
              }
              ariaLabel="Energy before"
            />
          </Field>

          <Field label="Energy after" helper="Same scale.">
            <AutosaveScore
              value={form.energyAfter}
              onSave={(v) => setForm((f) => ({ ...f, energyAfter: v }))}
              ariaLabel="Energy after"
            />
          </Field>

          <Field label="Did they understand my value?">
            <SegmentedSelect<UnderstoodValue>
              options={[
                { value: "yes", label: "Yes" },
                { value: "no", label: "No" },
                { value: "unclear", label: "Unclear" },
              ]}
              value={form.understoodValue}
              onChange={(v) =>
                setForm((f) => ({ ...f, understoodValue: v }))
              }
              ariaLabel="Did they understand my value"
            />
          </Field>

          <Field label="Would I work with them on a hard problem?">
            <SegmentedSelect<HardProblemFit>
              options={[
                { value: "yes", label: "Yes" },
                { value: "maybe", label: "Maybe" },
                { value: "no", label: "No" },
              ]}
              value={form.hardProblemFit}
              onChange={(v) =>
                setForm((f) => ({ ...f, hardProblemFit: v }))
              }
              ariaLabel="Hard-problem fit"
            />
          </Field>

          <Field
            label="Market pull"
            helper="Did the world reach toward you? Tag what actually happened."
          >
            <div style={{ display: "grid", gap: 6 }}>
              {MARKET_PULL_SIGNALS.map((sig) => (
                <CheckboxRow
                  key={sig.key}
                  label={sig.label}
                  helper={sig.helper}
                  checked={form.marketPull.includes(sig.key)}
                  onChange={() => toggleMarketPull(sig.key)}
                />
              ))}
            </div>
          </Field>

          <Field
            label="Key quote or signal"
            helper="Optional. Their words verbatim if possible."
          >
            <textarea
              className="gh-textarea"
              rows={2}
              value={form.keyQuote}
              onChange={(e) =>
                setForm((f) => ({ ...f, keyQuote: e.target.value }))
              }
              placeholder="One line. What do you want to remember?"
              style={MOBILE_INPUT_STYLE}
              aria-label="Key quote or signal"
            />
          </Field>

          <Field label="Follow-up action" helper="Optional. One concrete step.">
            <input
              className="gh-input"
              value={form.followUpAction}
              onChange={(e) =>
                setForm((f) => ({ ...f, followUpAction: e.target.value }))
              }
              placeholder="e.g. send governance angle by Friday"
              style={MOBILE_INPUT_STYLE}
              aria-label="Follow-up action"
            />
          </Field>

          <Field label="Follow-up urgency">
            <SegmentedSelect<FollowupUrgency>
              options={[
                { value: "today", label: "Today" },
                { value: "48h", label: "48h" },
                { value: "later", label: "Later" },
                { value: "none", label: "None" },
              ]}
              value={form.followUpUrgency}
              onChange={(v) =>
                setForm((f) => ({ ...f, followUpUrgency: v }))
              }
              ariaLabel="Follow-up urgency"
            />
          </Field>

          <Btn
            variant="primary"
            onClick={handleSave}
            style={{
              minHeight: 48,
              fontSize: 15,
              fontWeight: 600,
              marginTop: 4,
            }}
          >
            Save conversation
          </Btn>
        </div>
      </Card>

      {/* ===================== 3. Live overview + export ===================== */}
      <Card style={{ padding: 24 }}>
        <Eyebrow>Today's overview</Eyebrow>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
            gap: 24,
            marginTop: 16,
            marginBottom: 24,
          }}
        >
          <Stat label="Conversations logged" value={String(count)} />
          <Stat
            label="Avg energy gain"
            value={avgGainLabel}
            emphasis={
              avgGainLabel !== "—" && parseFloat(avgGainLabel) > 0
            }
          />
          <Stat label="Follow-ups within 48h" value={String(followups48h)} />
        </div>
        <Btn
          variant="dark"
          onClick={handleExport}
          style={{ minHeight: 44, width: "100%" }}
        >
          Export AI Tour Brief
        </Btn>
      </Card>
    </Page>
  );
}

// ==========================================================================
// Sub-components
// ==========================================================================

const MOBILE_INPUT_STYLE: CSSProperties = { fontSize: 16 };

function Field({
  label,
  helper,
  children,
}: {
  label: string;
  helper?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div
        style={{
          fontSize: 13,
          fontWeight: 600,
          color: "var(--gh-ink)",
          marginBottom: helper ? 4 : 8,
        }}
      >
        {label}
      </div>
      {helper && (
        <div
          style={{
            fontSize: 12.5,
            color: "var(--gh-muted)",
            lineHeight: 1.5,
            marginBottom: 8,
          }}
        >
          {helper}
        </div>
      )}
      {children}
    </div>
  );
}

function DirectionPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const options = [...DIRECTION_BUTTONS, UNCLEAR_LABEL];
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
        gap: 8,
      }}
    >
      {options.map((label) => {
        const on = value === label;
        const isUnclear = label === UNCLEAR_LABEL;
        return (
          <button
            key={label}
            type="button"
            onClick={() => onChange(on ? "" : label)}
            style={{
              minHeight: 48,
              padding: "10px 12px",
              borderRadius: 10,
              border: `1px solid ${
                on
                  ? "var(--gh-rust)"
                  : isUnclear
                  ? "var(--gh-line)"
                  : "var(--gh-line)"
              }`,
              background: on
                ? "var(--gh-rust)"
                : isUnclear
                ? "var(--gh-canvas-deep)"
                : "var(--gh-surface)",
              color: on
                ? "var(--gh-canvas)"
                : isUnclear
                ? "var(--gh-faint)"
                : "var(--gh-ink)",
              fontFamily: "var(--gh-sans)",
              fontSize: 13.5,
              fontWeight: on ? 600 : 500,
              textAlign: "left",
              lineHeight: 1.35,
              cursor: "pointer",
              transition: "all var(--gh-dur-base) var(--gh-ease)",
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function Toast({
  message,
  action,
}: {
  message: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "fixed",
        top: 84,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 50,
        background: "var(--gh-ink)",
        color: "var(--gh-canvas)",
        padding: "10px 16px",
        borderRadius: 999,
        fontSize: 13.5,
        fontWeight: 500,
        boxShadow: "var(--gh-shadow-float)",
        maxWidth: "90vw",
        display: "flex",
        alignItems: "center",
        gap: 12,
      }}
    >
      <span>{message}</span>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          style={{
            background: "transparent",
            border: "1px solid rgba(245,244,241,0.35)",
            color: "var(--gh-canvas)",
            padding: "4px 10px",
            borderRadius: 999,
            fontFamily: "var(--gh-sans)",
            fontSize: 12,
            fontWeight: 600,
            letterSpacing: "0.02em",
            cursor: "pointer",
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

// ==========================================================================
// Markdown brief
// ==========================================================================

function buildBriefMarkdown(
  eventToday: Conversation[],
  directions: Direction[],
  hypothesis: Hypothesis | undefined
): string {
  const longDate = new Date().toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  const dirById = (id?: string) =>
    id ? directions.find((d) => d.id === id) : undefined;

  // ---- Conversations logged today (in order logged) ----
  const ordered = [...eventToday].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt)
  );

  const conversationsBlock =
    ordered.length === 0
      ? "_No conversations logged yet._"
      : ordered
          .map((c) => {
            const dir = dirById(c.relatedDirectionId);
            const orgOrRole = c.organization || c.role || "—";
            const eb =
              typeof c.energyBefore === "number" ? c.energyBefore : "—";
            const ea =
              typeof c.energyAfter === "number" ? c.energyAfter : "—";
            let gain: string;
            if (
              typeof c.energyBefore === "number" &&
              typeof c.energyAfter === "number"
            ) {
              const g = c.energyAfter - c.energyBefore;
              gain = g > 0 ? `+${g}` : `${g}`;
            } else {
              gain = "—";
            }
            const understood = parseTag(c.notes, "understood_value") || "—";
            const hardFit = c.workWithOnHardProblem || "—";
            const mp = parseMarketPull(c.notes);
            const mpStr = mp.length > 0 ? mp.join(", ") : "none yet";
            const insight = c.keyInsight || "—";
            const fua = c.followUpAction || "—";
            const urg = parseTag(c.notes, "followup_urgency") || "—";
            const personLabel = c.person || "(unnamed)";

            return `### ${personLabel} — ${orgOrRole}
- **Direction:** ${dir?.name || "Unclear"}
- **Energy:** ${eb} → ${ea}  (${gain})
- **Understood value:** ${understood}
- **Hard-problem fit:** ${hardFit}
- **Market pull:** ${mpStr}
- **Quote/signal:** ${insight}
- **Follow-up:** ${fua} _(urgency: ${urg})_`;
          })
          .join("\n\n");

  // ---- Strongest signals (top 3 by energy gain desc) ----
  const withGain = eventToday
    .filter(
      (c) =>
        typeof c.energyBefore === "number" &&
        typeof c.energyAfter === "number"
    )
    .map((c) => ({
      c,
      gain: (c.energyAfter as number) - (c.energyBefore as number),
    }))
    .sort((a, b) => b.gain - a.gain)
    .slice(0, 3);

  const strongestBlock =
    withGain.length > 0
      ? withGain
          .map(({ c, gain }) => {
            const gainStr = gain > 0 ? `+${gain}` : `${gain}`;
            const quote = c.keyInsight || "no quote captured";
            const personLabel = c.person || "(unnamed)";
            return `- ${personLabel} — gain ${gainStr}, ${quote}`;
          })
          .join("\n")
      : "_Not enough scored conversations yet._";

  // ---- Follow-ups due within 48h ----
  const fups = eventToday.filter((c) => {
    const u = parseTag(c.notes, "followup_urgency");
    return u === "today" || u === "48h";
  });
  const followupsBlock =
    fups.length > 0
      ? fups
          .map((c) => {
            const action = c.followUpAction || "(no action specified)";
            const urg = parseTag(c.notes, "followup_urgency");
            const personLabel = c.person || "(unnamed)";
            return `- [ ] ${action} — ${personLabel} (${urg})`;
          })
          .join("\n")
      : "_No urgent follow-ups captured._";

  // ---- Market language worth reusing (deduped insights) ----
  const insights = Array.from(
    new Set(eventToday.map((c) => c.keyInsight).filter(Boolean))
  );
  const marketLanguageBlock =
    insights.length > 0
      ? `## Market language worth reusing\n\n${insights
          .map((i) => `- ${i}`)
          .join("\n")}\n\n`
      : "";

  // ---- Directions tested today ----
  const directionsBlock = DIRECTION_BUTTONS.map((label) => {
    const seedName = DIRECTION_LABEL_TO_SEED_NAME[label];
    const dir = seedName
      ? directions.find((d) => d.name === seedName)
      : undefined;
    const n = dir
      ? eventToday.filter((c) => c.relatedDirectionId === dir.id).length
      : 0;
    return `- ${label}: ${n} conversation(s)`;
  }).join("\n");

  // ---- Hypothesis ----
  const hypStatement = hypothesis?.statement || "(no hypothesis set)";
  const hypConfidence =
    typeof hypothesis?.confidence === "number"
      ? `${hypothesis.confidence}/10`
      : "—/10";

  return `# AI Tour Brief — ${EVENT_TITLE}
_${longDate}_

## Current hypothesis
${hypStatement}
_Confidence: ${hypConfidence}_

## Conversations logged today

${conversationsBlock}

## Strongest signals
${strongestBlock}

## Follow-ups due within 48h
${followupsBlock}

${marketLanguageBlock}## Directions tested today
${directionsBlock}

## Next 7-day step
_To be written tonight or tomorrow morning._

## LLM analysis prompt

${LLM_ANALYSIS_PROMPT}
`;
}
