import { connectHost } from "@openchamber/sdk";
import { applyHostReady } from "@openchamber/sdk/ui";
import {
  API_PATHS,
  buildPayload,
  CURRENT_WINDOW_HOURS,
  windowSince,
} from "../shared/usage-payload.ts";
import {
  buildStatusView,
  type Row,
  type StatusView,
} from "../shared/status-view.ts";

const host = connectHost();
const root = document.querySelector<HTMLElement>("#root");
if (!root) throw new Error("Missing root");

const readJsonBody = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};

// Preferred path: the Integration adds the Authorization header, like the rail
// panel. The service never sees that token, so this is the only way the section
// can use the key configured in Settings → Integrations → Command Code.
const loadViaIntegration = async (): Promise<StatusView | null> => {
  try {
    const since = windowSince(CURRENT_WINDOW_HOURS);
    const [sub, credits, summary, current] = await Promise.all([
      host.request({ method: "GET", path: API_PATHS.subscriptions }),
      host.request({ method: "GET", path: API_PATHS.credits }),
      host.request({ method: "GET", path: API_PATHS.summary }),
      host.request({
        method: "GET",
        path: API_PATHS.summary,
        query: { since },
      }),
    ]);
    const responses = [sub, credits, summary, current];
    if (
      responses.some(
        (response) => response.status < 200 || response.status >= 300,
      )
    )
      return null;

    const payload = buildPayload(
      {
        subscription: readJsonBody(sub.body),
        creditsBody: readJsonBody(credits.body),
        summaryBody: readJsonBody(summary.body),
        currentBody: readJsonBody(current.body),
      },
      null,
    );
    return buildStatusView(payload, CURRENT_WINDOW_HOURS);
  } catch {
    return null;
  }
};

const loadViaService = async (): Promise<StatusView> => {
  try {
    const response = await host.serviceRequest({
      method: "GET",
      path: "/status",
    });
    if (response.status >= 200 && response.status < 300) {
      const view = JSON.parse(response.body) as StatusView;
      if (Array.isArray(view?.rows)) return view;
    }
  } catch {
    // Fall through to the note below.
  }
  return {
    rows: [
      {
        kind: "note",
        id: "error",
        text: "Unable to load Command Code usage. Try again shortly.",
        tone: "warning",
      },
    ],
  };
};

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const renderRow = (row: Row): HTMLElement => {
  if (row.kind === "note") {
    return element("div", `note note-${row.tone ?? "muted"}`, row.text);
  }
  const line = element("div", "row");
  line.append(element("span", "label", row.label));
  if (row.content?.kind === "bar") {
    const bar = element("div", "bar");
    const fill = element(
      "div",
      `bar-fill tone-${row.content.tone ?? "success"}`,
    );
    fill.style.width = `${Math.min(100, Math.max(0, row.content.value))}%`;
    bar.append(fill);
    line.append(bar);
  }
  if (row.value !== undefined) {
    line.append(
      element("span", `value tone-${row.valueTone ?? "muted"}`, row.value),
    );
  }
  if (row.tooltip) line.title = row.tooltip;
  return line;
};

const render = (view: StatusView): void => {
  const rows = element("div", "rows");
  for (const row of view.rows) rows.append(renderRow(row));
  root.replaceChildren(rows);
  // Fit the frame to the rows; the host clamps to its own bounds.
  void host
    .setHeight(Math.ceil(document.documentElement.scrollHeight))
    .catch(() => undefined);
};

const refresh = async (): Promise<void> => {
  const view = (await loadViaIntegration()) ?? (await loadViaService());
  render(view);
};

let started = false;
host.onReady((context) => {
  applyHostReady(context, document.documentElement);
  if (started) return;
  started = true;
  void refresh();
  window.setInterval(() => {
    void refresh();
  }, 60_000);
});
