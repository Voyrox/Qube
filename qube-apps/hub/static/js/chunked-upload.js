// Sends a large file in small pieces so it fits through proxy body limits.
// Resolves to an upload ID to submit as `upload_id` in place of the file.
const ChunkedUpload = (() => {
    const MAX_ATTEMPTS = 5;
    const RETRYABLE = new Set([408, 409, 422, 429]);

    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

    async function errorFrom(response) {
        const data = await response.json().catch(() => ({}));
        return new Error(data.error || `Upload failed (HTTP ${response.status})`);
    }

    async function sha256(buffer) {
        // Only available over HTTPS or on localhost.
        if (!globalThis.crypto?.subtle) return null;
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    }

    async function sendChunk(url, token, blob) {
        const body = await blob.arrayBuffer();
        const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/octet-stream' };
        const sum = await sha256(body);
        if (sum) headers['X-Chunk-SHA256'] = sum;

        for (let attempt = 1; ; attempt++) {
            let error;
            try {
                const response = await fetch(url, { method: 'PUT', headers, body });
                if (response.ok) return;
                error = await errorFrom(response);
                if (response.status < 500 && !RETRYABLE.has(response.status)) throw Object.assign(error, { fatal: true });
            } catch (e) {
                if (e.fatal) throw e;
                error = error || e;
            }
            if (attempt === MAX_ATTEMPTS) throw error;
            await wait(1000 * 2 ** (attempt - 1));
        }
    }

    async function cancel(uploadId, token) {
        try {
            await fetch(`/api/uploads/${uploadId}`, { method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` } });
        } catch {
            // The server clears abandoned uploads by itself.
        }
    }

    async function send(file, token, onProgress = () => { }) {
        const response = await fetch('/api/uploads', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: file.name, size: file.size })
        });
        if (!response.ok) throw await errorFrom(response);
        const { upload_id: uploadId, chunk_size: chunkSize, total_chunks: total } = await response.json();

        try {
            onProgress(0);
            for (let i = 0; i < total; i++) {
                const blob = file.slice(i * chunkSize, (i + 1) * chunkSize);
                await sendChunk(`/api/uploads/${uploadId}/chunks/${i}`, token, blob);
                onProgress(Math.floor(((i + 1) / total) * 100));
            }
        } catch (e) {
            await cancel(uploadId, token);
            throw e;
        }
        return uploadId;
    }

    return { send, cancel };
})();
