#!/usr/bin/env node
const rows = [
    {name: 'edge-proxy', status: 'running', image: 'caddy:2.10', pid: '4281', ports: '8080:80', memory: '18.2M', cpu: '0.1%', uptime: '2h 14m'},
    {name: 'qube-hub', status: 'running', image: 'nodejs:25.2.0', pid: '4366', ports: '3000:3000', memory: '72.0M', cpu: '0.3%', uptime: '1h 48m'},
    {name: 'build-cache', status: 'running', image: 'ubuntu:24.04', pid: '5093', ports: '-', memory: '42.3M', cpu: '0.2%', uptime: '35m 12s'},
    {name: 'docs-preview', status: 'stopped', image: 'nodejs:25.2.0', pid: '-', ports: '4173:4173', memory: '-', cpu: '-', uptime: '-'},
    {name: 'nightly-worker', status: 'exited', image: 'python:3.12.3', pid: '-', ports: '-', memory: '-', cpu: '-', uptime: '-'},
];

const args = process.argv.slice(2);
const [command] = args.filter(arg => arg !== '--no-color');
if (command === 'list' && args.includes('--json')) {
    process.stdout.write(`${JSON.stringify(rows)}\n`);
} else if (command === 'info' && args.includes('--json')) {
    const row = rows.find(item => item.name === args.at(-1) || item.pid === args.at(-1));
    if (!row) {
        process.stderr.write('✗ container not found\n');
        process.exitCode = 1;
    } else {
        process.stdout.write(`${JSON.stringify({
            ...row,
            image: `Voyrox:${row.image}`,
            created: '2026-12-30 12:06:41',
            network: 'Host',
            command: ['node', 'server.js'],
            working_directory: '/srv/qube/hub',
            volumes: [['/srv/qube/data', '/app/data']],
            environment: ['NODE_ENV=production', 'API_TOKEN=fixture-secret'],
        })}\n`);
    }
} else {
    process.stdout.write(`${JSON.stringify(args)}\n`);
    process.exitCode = command === 'stop' ? 7 : 0;
}
