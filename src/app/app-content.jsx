import React, { lazy, Suspense, useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { ToastContainer } from 'react-toastify';
import AuthLoadingWrapper from '@/components/auth-loading-wrapper';
import { botNotification } from '@/components/bot-notification/bot-notification';
import useLiveChat from '@/components/chat/useLiveChat';
import { getUrlBase } from '@/components/shared';
import TransactionDetailsModal from '@/components/transaction-details';
import { api_base, ApiHelpers, ServerTime } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import useDevMode from '@/hooks/useDevMode';
import { useStore } from '@/hooks/useStore';
import useThemeSwitcher from '@/hooks/useThemeSwitcher';
import { isPreviewMode } from '@/utils/is-preview-mode';
import { ThemeProvider } from '@deriv-com/quill-ui';
import { setSmartChartsPublicPath } from '@deriv-com/smartcharts-champion';
import { localize } from '@deriv-com/translations';
import Audio from '../components/audio';
import BlocklyLoading from '../components/blockly-loading';
import BotStopped from '../components/bot-stopped';
import FreshTradingWorkspace from '../viitrader/FreshTradingWorkspace';
import './app.scss';
import '../components/bot-notification/bot-notification.scss';

const PreviewBranding = process.env.NEXT_PUBLIC_APP_BUILD === 'true' ? lazy(() => import('../preview/preview-branding')) : null;

const AppContent = observer(() => {
    const [is_api_initialized, setIsApiInitialized] = React.useState(false);
    const [is_loading, setIsLoading] = React.useState(true);
    const store = useStore();
    const { app, transactions, common, client } = store;
    const { is_dark_mode_on } = useThemeSwitcher();
    const { recovered_transactions, recoverPendingContracts } = transactions;
    const is_subscribed_to_msg_listener = React.useRef(false);
    const msg_listener = React.useRef(null);
    const { connectionStatus } = useApiBase();
    useDevMode();

    useEffect(() => {
        if (isPreviewMode()) return;
        if (!process.env.NEXT_PUBLIC_DERIV_APP_ID) botNotification(localize('Waiting for environment variables to be set…'), undefined, { type: 'warning' });
    }, []);

    const livechat_client_information = {
        is_client_store_initialized: client?.is_logged_in ? true : !!client,
        is_logged_in: client?.is_logged_in,
        loginid: client?.loginid,
        currency: client?.currency,
        residence: client?.residence,
        email: '',
        first_name: '',
        last_name: '',
    };
    useLiveChat(livechat_client_information);

    useEffect(() => {
        if (connectionStatus === CONNECTION_STATUS.OPENED) {
            setIsApiInitialized(true);
            common.setSocketOpened(true);
        } else common.setSocketOpened(false);
    }, [common, connectionStatus]);

    const { current_language } = common;
    const html = document.documentElement;
    React.useEffect(() => {
        html?.setAttribute('lang', current_language.toLowerCase());
        html?.setAttribute('dir', current_language.toLowerCase() === 'ar' ? 'rtl' : 'ltr');
    }, [current_language, html]);

    const handleMessage = React.useCallback(({ data }) => {
        if (data?.msg_type === 'proposal_open_contract' && !data?.error) {
            const contract = data.proposal_open_contract;
            if (contract?.status !== 'open' && !recovered_transactions?.includes(contract?.contract_id)) recoverPendingContracts(contract);
        }
    }, [recovered_transactions, recoverPendingContracts]);

    React.useEffect(() => { setSmartChartsPublicPath(getUrlBase('/js/smartcharts/')); }, []);

    React.useEffect(() => {
        if (!is_subscribed_to_msg_listener.current && client.is_logged_in && is_api_initialized && api_base?.api) {
            is_subscribed_to_msg_listener.current = true;
            msg_listener.current = api_base.api.onMessage()?.subscribe(handleMessage);
        }
        return () => {
            if (is_subscribed_to_msg_listener.current && msg_listener.current) {
                is_subscribed_to_msg_listener.current = false;
                msg_listener.current.unsubscribe?.();
            }
        };
    }, [is_api_initialized, client.is_logged_in, client.loginid, handleMessage, connectionStatus]);

    const init = () => {
        ServerTime.init(common);
        app.setDBotEngineStores();
        ApiHelpers.setInstance(app.api_helpers_store);
        import('@/utils/gtm').then(({ default: GTM }) => GTM.init(store));
    };

    const symbolInitTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    const changeActiveSymbolLoadingState = () => {
        init();
        if (symbolInitTimer.current) clearTimeout(symbolInitTimer.current);

        let attempts = 0;
        const retrieveActiveSymbols = () => {
            const activeSymbols = ApiHelpers?.instance?.active_symbols;
            if (!activeSymbols) {
                attempts += 1;
                if (attempts >= 50) {
                    console.warn('[SIMBAVII] Active-symbol service was not ready after 10 seconds; keeping the workspace available.');
                    setIsLoading(false);
                    symbolInitTimer.current = null;
                    return;
                }
                symbolInitTimer.current = setTimeout(retrieveActiveSymbols, 200);
                return;
            }

            let timeoutId: ReturnType<typeof setTimeout> | undefined;
            const timeout = new Promise<void>(resolve => {
                timeoutId = setTimeout(() => {
                    console.warn('[SIMBAVII] Active-symbol retrieval timed out; keeping the workspace available.');
                    resolve();
                }, 10000);
            });
            const retrieval = Promise.resolve(activeSymbols.retrieveActiveSymbols(true))
                .catch(error => {
                    console.warn('[SIMBAVII] Active-symbol retrieval failed; keeping the workspace available.', error);
                });
            void Promise.race([retrieval, timeout]).finally(() => {
                if (timeoutId) clearTimeout(timeoutId);
                setIsLoading(false);
                symbolInitTimer.current = null;
            });
        };

        retrieveActiveSymbols();
    };

    React.useEffect(() => () => {
        if (symbolInitTimer.current) clearTimeout(symbolInitTimer.current);
    }, []);

    React.useEffect(() => {
        if (is_api_initialized) {
            init();
            setIsLoading(true);
            if (!client.is_logged_in) changeActiveSymbolLoadingState();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [is_api_initialized]);

    React.useEffect(() => {
        if (client.is_logged_in && is_api_initialized) changeActiveSymbolLoadingState();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [is_api_initialized, client.loginid]);

    return (
        <React.Fragment>
            {PreviewBranding && <Suspense fallback={null}><PreviewBranding uiReady={!is_loading} /></Suspense>}
            <AuthLoadingWrapper>
                <ThemeProvider theme='dark'>
                    <div className='bot-dashboard bot fresh-app-root' data-testid='dt_bot_dashboard'>
                        <FreshTradingWorkspace />
                        {!is_loading && (
                            <>
                                <BlocklyLoading />
                                <Audio />
                                <BotStopped />
                                <TransactionDetailsModal />
                                <ToastContainer limit={3} draggable={false} />
                            </>
                        )}
                    </div>
                </ThemeProvider>
            </AuthLoadingWrapper>
        </React.Fragment>
    );
});
export default AppContent;
