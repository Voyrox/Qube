import {execFile, spawn} from 'node:child_process';
import {realpath} from 'node:fs/promises';
import {constants} from 'node:os';
import {promisify, stripVTControlCharacters} from 'node:util';

export type Container = {
    status: string;
    name: string;
    image: string;
    pid: string;
    ports: string;
    memory: string;
    cpu: string;
    uptime: string;
};

export type Details = {
    status: string;
    name: string;
    image: string;
    pid: string;
    ports: string;
    uptime: string;
    created: string;
    network: string;
    command: string[] | null;
    working_directory: string;
    volumes: [string, string][] | null;
    environment: string[] | null;
};

export type Runtime = {
    list: (signal?: AbortSignal) => Promise<Container[]>;
    info: (name: string, signal?: AbortSignal) => Promise<Details>;
    run: (args: string[]) => Promise<number>;
};

export function clean(value: string): string {
    return stripVTControlCharacters(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
}

export function errorText(error: unknown): string {
    return clean(error instanceof Error ? error.message : String(error));
}

const exec = promisify(execFile);

export function createRuntime(frontend: string): Runtime {
    const binary = process.env.QUBE_BIN || '/usr/local/bin/qube';

    async function resolveBinary() {
        try {
            const path = await realpath(binary);
            if (path === await realpath(frontend)) {
                throw new Error('QUBE_BIN points to the Ink CLI. Set it to the native Go binary.');
            }
            return path;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                throw new Error(`Native Qube binary not found at ${binary}. Install Qube or set QUBE_BIN to its path.`);
            }
            throw error;
        }
    }

    async function readJSON<T>(args: string[], signal?: AbortSignal): Promise<T> {
        const path = await resolveBinary();
        let output: string;
        try {
            const result = await exec(path, ['--no-color', ...args], {
                signal, timeout: 10_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
            });
            output = result.stdout;
        } catch (error) {
            const failure = error as NodeJS.ErrnoException & {stderr?: string; killed?: boolean};
            if (signal?.aborted) throw error;
            if (failure.killed) throw new Error('The native Qube command timed out.');
            throw new Error(failure.stderr?.trim() || errorText(error));
        }
        try {
            return JSON.parse(output) as T;
        } catch {
            throw new Error('The native Qube command returned invalid JSON.');
        }
    }

    return {
        async list(signal) {
            const rows = await readJSON<Container[]>(['list', '--json'], signal);
            if (!Array.isArray(rows)) throw new Error('The native Qube command did not return a container list.');
            return rows;
        },
        async info(name, signal) {
            const details = await readJSON<Details>(['info', '--json', '--', name], signal);
            if (!details || typeof details.name !== 'string') {
                throw new Error('The native Qube command did not return container details.');
            }
            return details;
        },
        async run(args) {
            const path = await resolveBinary();
            return new Promise((resolve, reject) => {
                const child = spawn(path, args, {stdio: 'inherit'});
                child.once('error', reject);
                child.once('close', (code, signal) => {
                    resolve(code ?? (signal ? 128 + constants.signals[signal] : 1));
                });
            });
        },
    };
}
