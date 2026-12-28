import { lazy, Suspense, useEffect, useRef } from 'react';
import { observer } from 'mobx-react-lite';
import ErrorBoundary from '@/components/error-component/error-boundary';
import ErrorComponent from '@/components/error-component/error-component';
import ChunkLoader from '@/components/loader/chunk-loader';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import './app-root.scss';

const AppContent = lazy(() => import('./app-content'));

const AppRootLoader = () => <ChunkLoader message={localize('Loading...')} />;

const ErrorComponentWrapper = observer(() => {
    const { common } = useStore();
    if (!common.error) return null;
    return (
        <ErrorComponent
            header={common.error?.header}
            message={common.error?.message}
            redirect_label={common.error?.redirect_label}
            redirectOnClick={common.error?.redirectOnClick}
            should_clear_error_on_click={common.error?.should_clear_error_on_click}
            setError={common.setError}
            redirect_to={common.error?.redirect_to}
            should_redirect={common.error?.should_redirect}
        />
    );
});

const AppRoot = () => {
    const store = useStore();
    const api_base_initialized = useRef(false);

    // Start Deriv API initialization in the background. The public SIMBAVII
    // landing page must render immediately and must not wait for API readiness.
    useEffect(() => {
        let mounted = true;
        const initializeApi = async () => {
            // OAuth callback in App.tsx owns the first authenticated socket initialization.
            // Avoid opening an unauthenticated socket here and immediately replacing it
            // during the callback, which can race Deriv's authorize handshake on mobile.
            if (new URLSearchParams(window.location.search).has('code')) return;
            if (api_base_initialized.current) return;
            try {
                await api_base.init();
                api_base_initialized.current = true;
            } catch (error) {
                console.error('API initialization failed:', error);
            }
        };
        if (mounted) void initializeApi();
        return () => { mounted = false; };
    }, []);

    if (!store) return <AppRootLoader />;

    return (
        <Suspense fallback={<AppRootLoader />}>
            <ErrorBoundary root_store={store}>
                <ErrorComponentWrapper />
                <AppContent />
            </ErrorBoundary>
        </Suspense>
    );
};

export default AppRoot;
