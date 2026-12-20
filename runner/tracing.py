"""Shared OpenTelemetry setup for API and operator/worker processes."""
import os
import threading
from opentelemetry import trace

_lock = threading.Lock()

def initialize_tracing(service_name=None):
    provider = trace.get_tracer_provider()
    if provider.__class__.__name__ != "ProxyTracerProvider":
        return provider
    with _lock:
        provider = trace.get_tracer_provider()
        if provider.__class__.__name__ == "ProxyTracerProvider":
            if not os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT"):
                return provider
            from opentelemetry.sdk.resources import Resource
            from opentelemetry.sdk.trace import TracerProvider
            from opentelemetry.sdk.trace.export import BatchSpanProcessor
            from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

            name = service_name or os.getenv("OTEL_SERVICE_NAME") or "autopm-runner"
            provider = TracerProvider(resource=Resource.create({"service.name": name}))
            provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
            trace.set_tracer_provider(provider)
    return trace.get_tracer_provider()

def get_tracer(scope):
    initialize_tracing()
    return trace.get_tracer(scope)
