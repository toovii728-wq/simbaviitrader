import React from 'react';
import { observer } from 'mobx-react-lite';
import Flyout from '@/components/flyout';
import { useStore } from '@/hooks/useStore';
import StopBotModal from '../dashboard/stop-bot-modal';
import Toolbar from './toolbar';
import Toolbox from './toolbox';
import './workspace.scss';

const WorkspaceWrapper = observer(() => {
    const { blockly_store, run_panel } = useStore();
    const { onMount, onUnmount, is_loading } = blockly_store;
    const { is_running } = run_panel;

    React.useEffect(() => {
        onMount();
        return () => {
            onUnmount();
        };
    }, []);

    if (is_loading) return null;

    if (window.Blockly?.derivWorkspace)
        return (
            <React.Fragment>
                <Toolbox />
                <Toolbar />
                <div className='simbavii-native-run-controls'>
                    <button type='button' className={is_running ? 'is-running' : ''} onClick={() => is_running ? run_panel.onStopButtonClick() : run_panel.onRunButtonClick()}>
                        {is_running ? 'STOP BOT' : 'RUN BOT'}
                    </button>
                </div>
                <Flyout />
                <StopBotModal />
            </React.Fragment>
        );

    return null;
});

export default WorkspaceWrapper;
