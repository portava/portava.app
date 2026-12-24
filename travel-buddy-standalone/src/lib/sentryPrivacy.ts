type Breadcrumb = import('@sentry/react-native').Breadcrumb;
type Event = import('@sentry/react-native').Event;

export function diagnosticUserId(id: unknown): string | undefined {
  return typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ? id : undefined;
}

// Native stacks can repeat error messages, paths and fetch URLs. Only keep
// bundle identities and bounded source positions from actual frame lines.
export function diagnosticFrames(stack?: string): string {
  const positions: string[] = [];
  for (const line of (stack ?? '').slice(0, 20000).split('\n')) {
    if (!/^\s*(?:at |in )/.test(line) && !line.includes('@')) continue;
    const match = /(?:^|[\s(@/])(?:(main\.jsbundle|index(?:\.(?:ios|android))?\.bundle)|[^/:()\s]+\.[jt]sx?):(\d{1,8})(:\d{1,8})?\)?\s*$/.exec(line);
    if (match) positions.push('    at app:///' + (match[1] ?? 'source.js') + ':' + match[2] + (match[3] ?? ''));
    if (positions.length === 40) break;
  }
  return positions.join('\n');
}

export function diagnosticError(input: unknown): Error {
  const copy = new Error('Application error'); // i18n-ignore: one name in all languages, or one error becomes several in the crash service
  copy.stack = undefined;
  try {
    if (input instanceof Error) {
      if (/^(Type|Syntax|Reference|Range|Abort|Timeout)Error$/.test(input.name)) copy.name = input.name;
      const frames = diagnosticFrames(input.stack);
      if (frames) copy.stack = copy.name + '\n' + frames;
    }
  } catch { /* An error with a throwing stack accessor is still reportable. */ }
  return copy;
}

function httpFields(data?: Record<string, unknown>) {
  const method = data?.method ?? data?.['http.request.method'];
  const status = data?.status_code ?? data?.['http.response.status_code'];
  return {
    method: typeof method === 'string' && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method) ? method : undefined,
    status_code: typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
  };
}

function breadcrumb({category, level, timestamp, data, message}: Breadcrumb): Breadcrumb {
  // The service reporter supplies a fixed operation and an HTTP status.
  if (category === 'service-error') {
    const status = data?.status;
    return {category, level, timestamp, message, data: {status: typeof status === 'number' ? status : undefined}};
  }
  return {category, level, timestamp, data: httpFields(data)};
}

// Apply to the final event too. A restored scope or a direct capture can add
// breadcrumbs without passing through beforeBreadcrumb. Keep frames intact
// for release source maps, but omit server sentences and network payloads.
function protect<T extends Event>(event: T): T {
  const id = diagnosticUserId(event.user?.id);
  event.user = id ? {id} : undefined;
  event.breadcrumbs = event.breadcrumbs?.map(breadcrumb);
  delete event.request;
  delete event.extra;
  delete event.message;
  for (const error of event.exception?.values ?? []) {
    error.value = 'Application error'; // i18n-ignore: as above
    if (error.mechanism) delete error.mechanism.data;
  }
  if (event.transaction && (event.transaction_info?.source !== 'route' || /[?#]/.test(event.transaction))) {
    event.transaction = 'mobile';
  }
  const sampling = event.sdkProcessingMetadata?.dynamicSamplingContext;
  if (sampling) delete sampling.transaction;
  const trace = event.contexts?.trace;
  if (trace) {
    trace.data = httpFields(trace.data);
    delete trace.description;
  }
  for (const span of event.spans ?? []) {
    delete span.description;
    span.data = httpFields(span.data);
  }
  return event;
}

export const diagnosticOptions = {
  sendDefaultPii: false,
  beforeBreadcrumb: breadcrumb,
  beforeSend: protect,
  beforeSendTransaction: protect,
};
