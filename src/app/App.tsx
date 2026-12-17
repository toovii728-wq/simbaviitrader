import { lazy, Suspense } from 'react';
import React from 'react';
import { createBrowserRouter, createRoutesFromElements, Route, RouterProvider } from 'react-router';
import { cleanupUrl, handleOAuthCallback } from '@/external/deriv-core';
import ChunkLoader from '@/components/loader/chunk-loader';
import LocalStorageSyncWrapper from '@/components/localStorage-sync-wrapper';
import RoutePromptDialog from '@/components/route-prompt-dialog';
import { useAccountSwitching } from '@/hooks/useAccountSwitching';
import { useLanguageFromURL } from '@/hooks/useLanguageFromURL';
import { StoreProvider } from '@/hooks/useStore';
import { isPreviewMode, PREVIEW_BASE_PATH } from '@/utils/is-preview-mode';
import { localize, TranslationProvider } from '@deriv-com/translations';
import CoreStoreProvider from './CoreStoreProvider';
import { isAuthorized$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import i18nInstance from './i18n';
import './app-root.scss';

const Layout = lazy(() => import('../components/layout'));
const AppRoot = lazy(() => import('./app-root'));

/**
 * Component wrapper to handle language URL parameter
 * Uses the useLanguageFromURL hook to process language switching
 */
const LanguageHandler = ({ children }: { children: React.ReactNode }) => {
    useLanguageFromURL();
    return <>{children}</>;
};

// The static preview build is served under /bot/preview (see rsbuild.config.ts
// assetPrefix), so React Router must resolve routes under that prefix. Standalone
// partner deploys are served at the root, so no basename there.
const routerBasename = isPreviewMode() ? PREVIEW_BASE_PATH : undefined;

const router = createBrowserRouter(
    createRoutesFromElements(
        <Route
            path='/'
            element={
                <Suspense
                    fallback={<ChunkLoader message={localize('Please wait while we connect to the server...')} />}
                >
                    <TranslationProvider defaultLang='EN' i18nInstance={i18nInstance}>
                        <LanguageHandler>
                            <StoreProvider>
                                <LocalStorageSyncWrapper>
                                    <RoutePromptDialog />
                                    <CoreStoreProvider>
                                        <Layout />
                                    </CoreStoreProvider>
                                </LocalStorageSyncWrapper>
                            </StoreProvider>
                        </LanguageHandler>
                    </TranslationProvider>
                </Suspense>
            }
        >
            {/* All child routes will be passed as children to Layout */}
            <Route index element={<AppRoot />} />
            {/* App Builder embeds the template at /preview — render the same app shell */}
            <Route path='preview' element={<AppRoot />} />
        </Route>
    ),
    { basename: routerBasename }
);

/**
 * Main App component
 *
 * Responsibilities:
 * 1. OAuth callback handling (via vendored deriv-core handleOAuthCallback)
 * 2. Account switching from URL (via useAccountSwitching hook)
 * 3. Router provider setup
 */
function App() {
    const [oauthStatus, setOauthStatus] = React.useState<{ stage: string; error?: string } | null>(null);

    // Handle account switching via URL parameter
    useAccountSwitching();

    React.useEffect(() => {
        const urlParams = new URLSearchParams(window.location.search);
        if (!urlParams.has('code')) return;

        const handleCallback = async () => {
            try {
                setOauthStatus({ stage: 'Verifying Deriv login…' });
                const authInfo = await handleOAuthCallback(window.location.href, {
                    clientId: process.env.NEXT_PUBLIC_DERIV_APP_ID || '',
                    redirectUri: window.location.origin,
                    scopes: 'trade',
                });

                if (!authInfo?.access_token) {
                    throw new Error('Deriv did not return an access token. Please try signing in again.');
                }

                setOauthStatus({ stage: 'Loading your Deriv accounts…' });
                const { DerivWSAccountsService } = await import('@/services/derivws-accounts.service');
                const accounts = await DerivWSAccountsService.fetchAccountsList(authInfo.access_token);

                if (!accounts || accounts.length === 0) {
                    throw new Error('Login was verified, but Deriv returned no trading accounts.');
                }

                DerivWSAccountsService.storeAccounts(accounts);
                const requestedLoginId = localStorage.getItem('active_loginid');
                const selectedAccount = (requestedLoginId && accounts.find(account => account.account_id === requestedLoginId)) || accounts[0];
                localStorage.setItem('active_loginid', selectedAccount.account_id);
                const isDemo =
                    selectedAccount.account_id.startsWith('VRT') || selectedAccount.account_id.startsWith('VRTC');
                localStorage.setItem('account_type', isDemo ? 'demo' : 'real');

                setOauthStatus({ stage: 'Deriv account received. Connecting to the trading server…' });
                const { api_base } = await import('@/external/bot-skeleton');
                await api_base.init(true);

                setOauthStatus({ stage: 'Waiting for Deriv to authorize the trading session…' });
                await new Promise<void>((resolve, reject) => {
                    let subscription: { unsubscribe: () => void } | undefined;
                    let authorizedImmediately = false;
                    const timeoutId = window.setTimeout(() => {
                        subscription?.unsubscribe();
                        reject(new Error('Deriv login was verified, but the trading connection did not finish authorizing within 25 seconds. Please try again.'));
                    }, 25000);
                    subscription = isAuthorized$.subscribe(isAuthorized => {
                        if (!isAuthorized) return;
                        authorizedImmediately = true;
                        window.clearTimeout(timeoutId);
                        subscription?.unsubscribe();
                        resolve();
                    });
                    if (authorizedImmediately) subscription.unsubscribe();
                });
                setOauthStatus(null);
            } catch (error) {
                console.error('OAuth callback error:', error);
                const message = error instanceof Error ? error.message : 'An unexpected error occurred during Deriv login.';
                setOauthStatus({ stage: 'Deriv login could not be completed.', error: message });
            } finally {
                cleanupUrl(window.location.origin);
            }
        };

        handleCallback();
    }, []);

    return (
        <>
            <RouterProvider router={router} />
            {oauthStatus && (
                <div
                    role='status'
                    aria-live='polite'
                    style={{
                        position: 'fixed',
                        zIndex: 10000,
                        left: 12,
                        right: 12,
                        bottom: 16,
                        maxWidth: 560,
                        margin: '0 auto',
                        padding: '14px 16px',
                        borderRadius: 12,
                        background: oauthStatus.error ? '#3b171d' : '#17251f',
                        color: '#fff',
                        border: `1px solid ${oauthStatus.error ? '#d65b68' : '#4c9b72'}`,
                        boxShadow: '0 8px 28px rgba(0,0,0,.35)',
                        fontSize: 14,
                    }}
                >
                    <div style={{ fontWeight: 700, marginBottom: 4 }}>{oauthStatus.stage}</div>
                    {oauthStatus.error && <div>{oauthStatus.error}</div>}
                    {oauthStatus.error && (
                        <button
                            type='button'
                            onClick={() => {
                                setOauthStatus(null);
                                window.location.assign(window.location.origin);
                            }}
                            style={{ marginTop: 10, padding: '8px 12px', borderRadius: 8, border: 0, cursor: 'pointer' }}
                        >
                            Try Deriv login again
                        </button>
                    )}
                </div>
            )}
        </>
    );
}

export default App;
