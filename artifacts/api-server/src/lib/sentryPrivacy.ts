import type { Breadcrumb, Event } from "@sentry/node";

// RequestData runs after middleware and can attach headers, bodies and bearer
// links even when sendDefaultPii is false. Restrict the final event as well
// as breadcrumbs collected earlier. Do not change Express's request object.
function method(value: unknown) {
  return typeof value === "string" && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(value) ? value : undefined;
}

function httpFields(data?: Record<string, unknown>) {
  const status = data?.status_code ?? data?.["http.response.status_code"] ?? data?.["http.status_code"];
  return {
    method: method(data?.method ?? data?.["http.request.method"] ?? data?.["http.method"]),
    status_code: typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
  };
}

function breadcrumb({category, level, timestamp, data}: Breadcrumb): Breadcrumb {
  return {category, level, timestamp, data: httpFields(data)};
}

function protect<T extends Event>(event: T): T {
  if (event.request) event.request = {method: method(event.request.method)};
  if (event.user) {
    const id = event.user.id;
    event.user = typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ? {id} : undefined;
  }
  // Keep template names supplied by the router. The SDK fallback derives its
  // transaction name from the concrete path, including link secrets.
  if (event.transaction && (event.transaction_info?.source !== "route" || /[?#]/.test(event.transaction))) {
    event.transaction = event.request?.method ?? "request";
  }
  const sampling = event.sdkProcessingMetadata?.dynamicSamplingContext;
  if (sampling) delete sampling.transaction;
  event.breadcrumbs = event.breadcrumbs?.map(breadcrumb);
  const trace = event.contexts?.trace;
  if (trace) {
    trace.data = httpFields(trace.data);
    delete trace.description;
  }
  for (const span of event.spans ?? []) {
    // HTTP descriptions and database statements can contain request values.
    delete span.description;
    span.data = httpFields(span.data);
  }
  if (event.exception?.values?.length) {
    delete event.message;
    delete event.extra;
    for (const error of event.exception.values) {
      error.value = "Server error";
      if (error.mechanism) delete error.mechanism.data;
    }
  }
  return event;
}

export const diagnosticOptions = {
  sendDefaultPii: false,
  beforeBreadcrumb: breadcrumb,
  beforeSend: protect,
  beforeSendTransaction: protect,
};
