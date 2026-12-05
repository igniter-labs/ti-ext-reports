<div
    id="{{ $this->getId('smart-reports-container') }}"
    class="p-3"
>
    @if($widgetTitle)
        <h6 class="widget-title">
            {{ $widgetTitle }}
        </h6>
    @endif

        @if($widget)
            {!! $widget->render() !!}
        @else
            <p class="text-muted">{{ lang('igniterlabs.reports::default.text_no_report_available_to_display') }}</p>
        @endif
</div>
