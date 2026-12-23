// Push notifications over ntfy.sh (free, no account), the same transport the
// OpenCode phone-alerts plugin uses.
//
// The topic is the only secret: anyone who knows it can push to the phone and
// read the server's short-lived message cache. It is therefore a runtime
// environment variable, read lazily at send time, and never committed or baked
// into the image. `PORTFOLIO_NTFY_TOPIC` may hold the same value as the OpenCode
// plugin's topic, so both apps ring the same phone.
const DEFAULT_NTFY_SERVER = 'https://ntfy.sh';
const REQUEST_TIMEOUT_MS = 10_000;

export type NtfyPriority = 'min' | 'low' | 'default' | 'high' | 'urgent';

export interface NtfyMessage {
  title: string;
  message: string;
  tags?: string[];
  priority?: NtfyPriority;
}

export type NtfyResult =
  | { sent: true; status: number }
  | { sent: false; reason: 'not-configured' | 'http-error' | 'network-error'; status?: number; detail?: string };

function ntfyServer(): string {
  const server = process.env.PORTFOLIO_NTFY_SERVER?.trim() || DEFAULT_NTFY_SERVER;
  return server.replace(/\/+$/, '');
}

export function isNtfyConfigured(): boolean {
  return Boolean(process.env.PORTFOLIO_NTFY_TOPIC?.trim());
}

// Headers rather than the JSON publish form: the message body stays plain text,
// which is what the phone renders, and a failure is still a plain HTTP status.
// Title values must remain ASCII; the emoji difference between this app's
// notifications and OpenCode's comes from `tags`, not the title.
export async function sendNtfyNotification(input: NtfyMessage): Promise<NtfyResult> {
  const topic = process.env.PORTFOLIO_NTFY_TOPIC?.trim();

  if (!topic) {
    console.warn('PORTFOLIO_NTFY_TOPIC environment variable not set. Notification not sent.');
    return { sent: false, reason: 'not-configured' };
  }

  const headers: Record<string, string> = {
    Title: input.title,
    Priority: input.priority ?? 'default',
  };
  if (input.tags?.length) headers.Tags = input.tags.join(',');

  try {
    const response = await fetch(`${ntfyServer()}/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers,
      body: input.message,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      const detail = `ntfy ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
      console.error(`ntfy notification failed: ${detail}`);
      return { sent: false, reason: 'http-error', status: response.status, detail };
    }

    console.log(`ntfy notification sent: ${input.title}`);
    return { sent: true, status: response.status };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error('Failed to send ntfy notification:', detail);
    return { sent: false, reason: 'network-error', detail };
  }
}

export async function sendAlertNotification(alert: {
  symbol: string;
  alert_type: string;
  threshold: number;
  condition: string;
  currentPrice: number;
  percentageChange?: number | null;
  currency?: 'USD' | 'BRL';
}): Promise<NtfyResult> {
  const unit = alert.currency === 'BRL' ? 'R$' : '$';
  let message = '';

  if (alert.alert_type === 'value') {
    message = `${alert.symbol} is now ${unit}${alert.currentPrice.toFixed(2)} - ${alert.condition} your ${unit}${alert.threshold.toFixed(2)} target.`;
  } else if (alert.alert_type === 'percentage') {
    const changeStr =
      alert.percentageChange !== null && alert.percentageChange !== undefined ? alert.percentageChange.toFixed(2) : 'unknown';
    message = `${alert.symbol} moved ${changeStr}% - ${alert.condition} your ${alert.threshold}% target.`;
  }

  return sendNtfyNotification({
    title: `Portfolio alert: ${alert.symbol}`,
    message,
    // Deliberately different from OpenCode's check/cross/lock/warning tags, so
    // the two notification sources are distinguishable at a glance.
    tags: ['chart_with_upwards_trend', 'moneybag'],
    priority: 'high',
  });
}
