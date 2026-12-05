// Reads a Server-Sent-Events stream with fetch() so the credential can be sent
// in the Authorization header (EventSource cannot send headers, which would
// force tokens into the URL). Reconnects with backoff until stopped.
//
//   const stream = LiveStream.open(url, { token, onEvent(name, data), onStatus(status, httpStatus) });
//   stream.stop();
//
// onStatus receives 'connecting' | 'open' | 'retrying' | 'closed'. A 401/403/404/410
// response is final: the stream closes and reports the HTTP status.
(function (window) {
    function open(url, options) {
        const opts = options || {};
        let stopped = false;
        let controller = null;
        let retryDelay = 1000;
        let retryTimer = null;

        function status(s, httpStatus) {
            if (opts.onStatus) opts.onStatus(s, httpStatus);
        }

        function dispatch(block) {
            let event = 'message';
            const dataLines = [];
            block.split('\n').forEach(function (line) {
                if (line.startsWith(':')) return;
                if (line.startsWith('event:')) event = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            });
            if (!dataLines.length) return;
            let data;
            try { data = JSON.parse(dataLines.join('\n')); } catch (e) { return; }
            if (opts.onEvent) opts.onEvent(event, data);
        }

        async function connect() {
            if (stopped) return;
            controller = new AbortController();
            status('connecting');
            let finalStop = false;
            try {
                const res = await fetch(url, {
                    headers: { Authorization: 'Bearer ' + opts.token, Accept: 'text/event-stream' },
                    signal: controller.signal,
                    cache: 'no-store'
                });
                if ([401, 403, 404, 410].includes(res.status)) {
                    finalStop = true;
                    stopped = true;
                    status('closed', res.status);
                    return;
                }
                if (!res.ok || !res.body) throw new Error('Stream failed: ' + res.status);

                status('open');
                retryDelay = 1000;
                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                for (;;) {
                    const chunk = await reader.read();
                    if (chunk.done) break;
                    buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n');
                    let idx;
                    while ((idx = buffer.indexOf('\n\n')) !== -1) {
                        const block = buffer.slice(0, idx);
                        buffer = buffer.slice(idx + 2);
                        if (block.trim()) dispatch(block);
                    }
                }
            } catch (e) {
                // network error or abort; handled below
            }
            if (stopped || finalStop) return;
            status('retrying');
            retryTimer = setTimeout(connect, retryDelay);
            retryDelay = Math.min(retryDelay * 2, 15000);
        }

        connect();

        return {
            stop: function () {
                stopped = true;
                clearTimeout(retryTimer);
                if (controller) controller.abort();
                status('closed');
            },
            // Called by pages that know the server closed the stream on purpose
            // (session ended, device revoked) so it is not reopened.
            halt: function () {
                stopped = true;
                clearTimeout(retryTimer);
                if (controller) controller.abort();
            }
        };
    }

    window.LiveStream = { open: open };
})(window);
