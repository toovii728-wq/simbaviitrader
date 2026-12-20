/**
 * Transport layer wrapper for SmartCharts Champion Adapter
 * Wraps the existing chart_api.api to match the TTransport interface
 */

import chart_api from '@/external/bot-skeleton/services/api/chart-api';
import type { TTransport } from './types';

// Logger utility for transport layer
const logger = {
    log: () => {}, // Disabled in production
    warn: console.warn.bind(console, '[SmartCharts Transport]'),
    error: console.error.bind(console, '[SmartCharts Transport]'),
};

// Shared mirror of the SmartChart's EXISTING Deriv tick subscription.
// Matches reads this buffer and listens to it; it never opens its own tick subscription.
export type ExistingDerivTick = { symbol: string; quote: number; epoch: number; pip_size?: number };
const existingTickBuffers = new Map<string, ExistingDerivTick[]>();
const existingTickListeners = new Map<string, Set<(tick: ExistingDerivTick) => void>>();

function publishExistingTick(symbol: string, tick: ExistingDerivTick) {
    if (!symbol || !Number.isFinite(tick.quote) || !Number.isFinite(tick.epoch)) return;
    const buffer = existingTickBuffers.get(symbol) || [];
    const alreadyStored = buffer.some(item => item.epoch === tick.epoch && item.quote === tick.quote);
    if (!alreadyStored) {
        buffer.push(tick);
        if (buffer.length > 1000) buffer.splice(0, buffer.length - 1000);
        existingTickBuffers.set(symbol, buffer);
        existingTickListeners.get(symbol)?.forEach(listener => listener(tick));
    }
}

function mirrorExistingStreamMessage(message: any, fallbackSymbol: string) {
    const symbol = String(message?.tick?.symbol || message?.echo_req?.ticks_history || fallbackSymbol || '');
    const pipSize = Number(message?.pip_size ?? message?.tick?.pip_size);
    const history = message?.history;
    if (Array.isArray(history?.prices) && Array.isArray(history?.times)) {
        history.prices.forEach((price: number, index: number) => {
            publishExistingTick(symbol, {
                symbol,
                quote: Number(price),
                epoch: Number(history.times[index]),
                pip_size: Number.isFinite(pipSize) ? pipSize : undefined,
            });
        });
    }
    const tick = message?.tick;
    if (tick) {
        const tickPipSize = Number(tick.pip_size ?? pipSize);
        publishExistingTick(symbol, {
            symbol,
            quote: Number(tick.quote),
            epoch: Number(tick.epoch),
            pip_size: Number.isFinite(tickPipSize) ? tickPipSize : undefined,
        });
    }
}

/** Return ticks already observed from the active SmartChart subscription. */
export function getExistingDerivTicks(symbol: string): ExistingDerivTick[] {
    return [...(existingTickBuffers.get(symbol) || [])];
}

/** Listen to the active SmartChart subscription without creating a Deriv request. */
export function subscribeToExistingDerivTicks(
    symbol: string,
    listener: (tick: ExistingDerivTick) => void
): () => void {
    const listeners = existingTickListeners.get(symbol) || new Set<(tick: ExistingDerivTick) => void>();
    listeners.add(listener);
    existingTickListeners.set(symbol, listeners);
    return () => {
        listeners.delete(listener);
        if (!listeners.size) existingTickListeners.delete(symbol);
    };
}

/**
 * Create transport wrapper around chart_api.api
 * @returns TTransport implementation
 */
export function createTransport(): TTransport {
    const subscriptions = new Map<string, any>();

    return {
        /**
         * Send one-shot API request
         */
        async send(request: any): Promise<any> {
            if (!chart_api.api) {
                await chart_api.init();
            }
            return chart_api.api.send(request);
        },

        /**
         * Subscribe to streaming data
         * @param request - API request with subscribe: 1
         * @param callback - Callback for streaming updates
         * @returns subscription ID
         */
        subscribe(request: any, callback: (response: any) => void): string {
            if (!chart_api.api) {
                throw new Error('Chart API not initialized');
            }
            // Generate a unique temporary ID for tracking
            const tempId = `temp-${Date.now()}-${Math.random()}`;

            // Send initial subscription request
            const subscribeRequest = { ...request, subscribe: 1 };

            // Set up global message listener first (before sending request)
            const messageSubscription = chart_api.api.onMessage()?.subscribe(({ data }: { data: any }) => {
                const subscriptionId = data?.subscription?.id;

                // Check if this message belongs to our subscription
                const storedSub = subscriptions.get(tempId);
                if (storedSub && subscriptionId) {
                    // Update the subscription with the real ID
                    if (!storedSub.realSubscriptionId) {
                        storedSub.realSubscriptionId = subscriptionId;
                        subscriptions.set(tempId, storedSub);
                    }

                    // Forward the message if it matches our subscription
                    if (subscriptionId === storedSub.realSubscriptionId) {
                        mirrorExistingStreamMessage(data, String(storedSub.request?.ticks_history || ''));
                        callback(data);
                    }
                }
            });

            // Store subscription info with temp ID
            subscriptions.set(tempId, {
                request: subscribeRequest,
                callback,
                messageSubscription,
                realSubscriptionId: null, // Will be set when we get the first response
            });

            // Send the subscription request
            chart_api.api
                .send(subscribeRequest)
                .then((response: any) => {
                    const subscriptionId = response?.subscription?.id;

                    if (subscriptionId) {
                        // Update stored subscription with real ID
                        const storedSub = subscriptions.get(tempId);
                        if (storedSub) {
                            storedSub.realSubscriptionId = subscriptionId;
                            subscriptions.set(tempId, storedSub);
                        }

                        // Mirror the initial history returned by this same subscription.
                        mirrorExistingStreamMessage(response, String(subscribeRequest.ticks_history || ''));
                        callback(response);
                    } else {
                        logger.error('No subscription ID in response:', response);
                    }
                })
                .catch((error: any) => {
                    logger.error('Subscription failed:', error);
                    // Clean up failed subscription
                    const storedSub = subscriptions.get(tempId);
                    if (storedSub?.messageSubscription) {
                        storedSub.messageSubscription.unsubscribe();
                    }
                    subscriptions.delete(tempId);
                });

            return tempId;
        },

        /**
         * Unsubscribe from streaming data
         * @param subscriptionId - Subscription ID to cancel (temp ID)
         */
        unsubscribe(subscriptionId: string): void {
            const subscription = subscriptions.get(subscriptionId);

            if (subscription) {
                // Cancel RxJS subscription
                if (subscription.messageSubscription) {
                    subscription.messageSubscription.unsubscribe();
                }

                // Send forget request to server using the real subscription ID
                if (chart_api.api && subscription.realSubscriptionId) {
                    chart_api.api.forget(subscription.realSubscriptionId);
                }

                // Clean up local storage
                subscriptions.delete(subscriptionId);
            } else {
                logger.warn('No subscription found for ID:', subscriptionId);
            }
        },

        /**
         * Unsubscribe from all streaming data of a specific type
         * @param msgType - Message type to unsubscribe from (optional)
         */
        unsubscribeAll(msgType?: string): void {
            if (chart_api.api) {
                if (msgType) {
                    chart_api.api.forgetAll(msgType);
                } else {
                    // Forget all ticks by default
                    chart_api.api.forgetAll('ticks');
                }
            }

            // Clean up local subscriptions
            subscriptions.clear();
        },
    };
}
