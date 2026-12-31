/// <reference lib="webworker" />
import { think } from './engine';
import type { EngineConfig } from './types';

/**
 * The route engine runs off the main thread so the UI stays responsive and can
 * stream progress while the beam is still deepening.
 */
self.onmessage = (event: MessageEvent<{ config: EngineConfig }>) => {
    const { config } = event.data;
    try {
        const result = think(config, {
            onProgress: progress => {
                (self as unknown as Worker).postMessage({ type: 'progress', progress });
            },
        });
        (self as unknown as Worker).postMessage({ type: 'result', result });
    } catch (error) {
        (self as unknown as Worker).postMessage({
            type: 'error',
            message: error instanceof Error ? error.message : String(error),
        });
    }
};
