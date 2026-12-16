import { useState, type ReactNode } from "react";
import {
  ArrowRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  ExternalLink,
  LoaderCircle,
} from "lucide-react";
import { Link } from "react-router-dom";
import { runtime } from "../platform/runtime";
import type { ReviewField, SourceRef } from "../domain/workspace";

export function Status({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "info" | "success" | "warning" | "danger";
}) {
  return <span className={"kx-status kx-status-" + tone}>{children}</span>;
}

export function Panel({
  title,
  action,
  children,
  className = "",
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={"kx-panel " + className}>
      {(title || action) && (
        <header className="kx-panel-header">
          {title && <h2>{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function Feedback({
  children,
  kind = "info",
}: {
  children: ReactNode;
  kind?: "info" | "loading" | "success" | "error";
}) {
  const Icon =
    kind === "loading"
      ? LoaderCircle
      : kind === "success"
        ? CircleCheck
        : kind === "error"
          ? CircleAlert
          : CircleHelp;
  return (
    <div
      className={"kx-feedback kx-feedback-" + kind}
      role={kind === "error" ? "alert" : "status"}
    >
      <Icon size={17} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

export function ActionLink({
  to,
  children,
  primary,
  arrow = true,
}: {
  to: string;
  children: ReactNode;
  primary?: boolean;
  arrow?: boolean;
}) {
  return (
    <Link
      to={to}
      className={
        "button button-normal " +
        (primary ? "button-primary" : "button-secondary")
      }
    >
      {children}
      {arrow && <ArrowRight size={16} aria-hidden="true" />}
    </Link>
  );
}

/** A requirement's old and new wording, shown like a code change. */
export function RequirementChange({ before, after, gone, beforeNote, afterNote }: {
  before?: string;
  after?: string;
  /** Said in place of new wording when there is none to show. */
  gone?: string;
  beforeNote?: string;
  afterNote?: string;
}) {
  return (
    <dl className="kx-rule">
      {before && (
        <div className="kx-rule-before">
          <dt><span className="kx-visually-hidden">Before</span></dt>
          <dd>{before}</dd>
          {beforeNote && <dd className="kx-rule-note">{beforeNote}</dd>}
        </div>
      )}
      {(after || gone) && (
        <div className={after ? "kx-rule-after" : "kx-rule-gone"}>
          <dt><span className="kx-visually-hidden">Now</span></dt>
          <dd>{after ?? gone}</dd>
          {after && afterNote && <dd className="kx-rule-note">{afterNote}</dd>}
        </div>
      )}
    </dl>
  );
}

export function ProjectRow({ to, action, label, className, children, iconOnly }: {
  to: string;
  action: string;
  iconOnly?: boolean;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <li className={className}>
      <Link className="kx-record-row" to={to} aria-label={label}>
        {children}
        {!iconOnly && <span className="kx-row-action" aria-hidden="true">{action}</span>}
      </Link>
    </li>
  );
}

export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="kx-empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function recordLink(kind: string, id: string) {
  return (
    "/jira?view=workspace&record=" +
    encodeURIComponent(kind) +
    "&id=" +
    encodeURIComponent(id)
  );
}

export function nativeRecordUrl(source: SourceRef, taskKey?: string) {
  if (!runtime.siteUrl) return undefined;
  if (source.kind === "confluence")
    return new URL(
      "/wiki/pages/viewpage.action?pageId=" + encodeURIComponent(source.id),
      runtime.siteUrl,
    ).href;
  const key = taskKey ?? source.id;
  if (!/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key)) return undefined;
  return new URL("/browse/" + encodeURIComponent(key), runtime.siteUrl).href;
}

export function NativeRecordLink({
  href,
  className,
  label,
  children,
}: {
  href: string;
  className?: string;
  label?: string;
  children: ReactNode;
}) {
  const [error, setError] = useState(false);
  return (
    <>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className={className}
        aria-label={label}
        onClick={(event) => {
          if (runtime.host !== "forge") return;
          event.preventDefault();
          setError(false);
          const url = new URL(href);
          const siteOrigin = runtime.siteUrl && new URL(runtime.siteUrl).origin;
          const target = url.origin === siteOrigin ? url.pathname + url.search + url.hash : url.href;
          void import("@forge/bridge")
            .then(({ router }) => router.open(target))
            .catch(() => setError(true));
        }}
      >
        {children}
        {!href.startsWith((runtime.siteUrl ?? "").replace(/\/$/, "") + "/browse/") && (
          <ExternalLink size={14} aria-hidden="true" />
        )}
      </a>
      {error && <span role="alert">Couldn’t open this record. Try again.</span>}
    </>
  );
}

const dateFormats = {
  dateTime: { dateStyle: "medium", timeStyle: "short" },
  day: { dateStyle: "long" },
  short: { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  time: { timeStyle: "short" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatProjectDate(at: string, style: keyof typeof dateFormats) {
  const locale = runtime.locale?.replaceAll("_", "-");
  const key = JSON.stringify([locale, runtime.timezone, style]);
  let formatter = formatters.get(key);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat(locale, {
        ...dateFormats[style],
        timeZone: runtime.timezone,
      });
    } catch {
      formatter = new Intl.DateTimeFormat(undefined, dateFormats[style]);
    }
    formatters.set(key, formatter);
  }
  const date = new Date(at);
  return Number.isFinite(date.getTime())
    ? formatter.format(date)
    : "Date unavailable";
}

export const projectDate = (at: string) => formatProjectDate(at, "dateTime");
export const projectShortDate = (at: string) => formatProjectDate(at, "short");
export const projectDay = (at: string) => formatProjectDate(at, "day");
export const projectTime = (at: string) => formatProjectDate(at, "time");

export function sourceLabel(source: SourceRef, label: string) {
  if (source.kind === "jira")
    return label === "Jira ticket " + source.id ? "Jira task" : label;
  const suffix = " (" + source.id + ")";
  if (label.endsWith(suffix)) return label.slice(0, -suffix.length);
  return label === "Confluence page " + source.id ? "Confluence page" : label;
}
export const countLabel = (
  count: number,
  single: string,
  plural = single + "s",
) => count + " " + (count === 1 ? single : plural);

export function fieldLabel(field: ReviewField, kind?: SourceRef["kind"]) {
  if (field === "body")
    return kind === "confluence" ? "Page content" : "Description";
  return field === "title" ? "Title" : "Priority";
}
