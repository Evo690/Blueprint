#!/usr/bin/env node
/**
 * Standalone route engine.
 *
 *   npm run engine -- --seed BLUEPRINT --goal naneinf --effort deep
 *   node engine/dist/route-engine.mjs --seed 2K9H9HN --goal size
 *
 * Everything the web app does, without a browser.
 */
import { run } from './cli/report';

interface NodeProcess {
    argv: Array<string>;
    stdout: { write: (chunk: string) => void };
    stderr: { write: (chunk: string) => void };
    exit: (code?: number) => void;
}

// Typed locally so the app's DOM tsconfig keeps working without node types.
const node = (globalThis as unknown as { process: NodeProcess }).process;

const { code, output } = run(node.argv.slice(2));
if (code === 0) {
    node.stdout.write(`${output}\n`);
} else {
    node.stderr.write(`${output}\n`);
}
node.exit(code);
