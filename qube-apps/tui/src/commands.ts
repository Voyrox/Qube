export const commands = [
    {usage: 'list', description: 'Browse local containers'},
    {usage: 'info <name|pid>', description: 'Inspect a container'},
    {usage: 'run --image <image> --cmd <command>', description: 'Create and run a container'},
    {usage: 'pull <user>:<image>:<version>', description: 'Download an image from Qube Hub'},
    {usage: 'start <name|pid>', description: 'Start a stopped container'},
    {usage: 'stop <name|pid>', description: 'Stop a running container'},
    {usage: 'eval <name|pid> [command]', description: 'Execute a command inside a container'},
    {usage: 'snapshot <name|pid>', description: 'Save a filesystem snapshot'},
    {usage: 'delete <name|pid>', description: 'Delete a container'},
    {usage: 'docker <dockerfilePath>', description: 'Convert and run a Dockerfile'},
];

// The prompt accepts arguments, not shell expressions. Quoted strings stay
// together and no shell expands variables or executes operators.
export function parseCommand(input: string): string[] {
    const args: string[] = [];
    let word = '';
    let started = false;
    let quote: "'" | '"' | undefined;
    for (let index = 0; index < input.length; index++) {
        const char = input[index];
        if (char === '\\' && quote !== "'") {
            const next = input[index + 1];
            if (next === undefined) throw new Error('Finish the trailing escape before running the command.');
            if (!quote || next === quote || next === '\\') {
                word += next;
                index++;
            } else {
                word += char;
            }
        } else if (quote) {
            if (char === quote) quote = undefined;
            else word += char;
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (/\s/.test(char)) {
            if (started) args.push(word);
            word = '';
            started = false;
            continue;
        } else {
            word += char;
        }
        started = true;
    }
    if (quote) throw new Error('Close the quoted argument before running the command.');
    if (started) args.push(word);
    return args[0] === 'qube' ? args.slice(1) : args;
}

export function structuredCommand(args: readonly string[]) {
    const [command, name] = args;
    if (args.length === 1 && (command === 'list' || command === 'ls' || command === 'ps')) {
        return {kind: 'list'} as const;
    }
    if (args.length === 2 && command === 'info' && name && !name.startsWith('-')) {
        return {kind: 'info', name} as const;
    }
    return undefined;
}
