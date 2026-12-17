import React from 'react';
import { observer } from 'mobx-react-lite';
import Flyout from '@/components/flyout';
import Journal from '@/components/journal';
import RunPanel, { StatisticsSummary } from '@/components/run-panel/run-panel';
import Summary from '@/components/summary';
import Tabs from '@/components/shared_ui/tabs';
import Transactions from '@/components/transactions';
import { useStore } from '@/hooks/useStore';
import { useDevice } from '@deriv-com/ui';
import StopBotModal from '../dashboard/stop-bot-modal';
import Toolbar from './toolbar';
import Toolbox from './toolbox';
import './workspace.scss';

const WorkspaceWrapper = observer(() => {
    const { blockly_store, run_panel, transactions, client } = useStore();
    const { onMount, onUnmount, is_loading } = blockly_store;
    const {
        is_running,
        active_index,
        setActiveTabIndex,
        onRunButtonClick,
        onStopButtonClick,
        toggleStatisticsInfoModal,
    } = run_panel;
    const { statistics } = transactions;
    const { isDesktop } = useDevice();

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
                <div className='simbavii-bottom-dock'>
                    <div className='simbavii-bottom-tabs'>
                        <Tabs active_index={active_index} onTabItemClick={setActiveTabIndex} top>
                            <div id='simbavii-bottom-summary' label='Summary'>
                                <Summary is_drawer_open={true} />
                            </div>
                            <div id='simbavii-bottom-transactions' label='Transactions'>
                                <Transactions is_drawer_open={true} />
                            </div>
                            <div id='simbavii-bottom-journal' label='Journal'>
                                <Journal />
                            </div>
                        </Tabs>
                    </div>
                    <StatisticsSummary
                        currency={client.currency || 'USD'}
                        is_mobile={!isDesktop}
                        lost_contracts={statistics.lost_contracts}
                        number_of_runs={statistics.number_of_runs}
                        total_stake={statistics.total_stake}
                        total_payout={statistics.total_payout}
                        toggleStatisticsInfoModal={toggleStatisticsInfoModal}
                        total_profit={statistics.total_profit}
                        won_contracts={statistics.won_contracts}
                    />
                    <div className='simbavii-bottom-runbar'>
                        <button
                            type='button'
                            className={is_running ? 'is-running' : ''}
                            onClick={() => (is_running ? onStopButtonClick() : onRunButtonClick())}
                        >
                            {is_running ? 'STOP BOT' : 'RUN BOT'}
                        </button>
                        <span>{is_running ? 'Bot is running' : 'Bot is not running'}</span>
                        <small>Powered by Deriv</small>
                    </div>
                </div>
                <Flyout />
                <StopBotModal />
                <RunPanel />
            </React.Fragment>
        );

    return null;
});

export default WorkspaceWrapper;
