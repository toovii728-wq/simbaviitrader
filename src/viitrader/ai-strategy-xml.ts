export type AiStrategy = 'OVER2' | 'UNDER7' | 'EVEN' | 'ODD';

export type AiBotConfig = {
    strategy: AiStrategy;
    symbol: string;
    entryDigit: number;
    takeProfit: number;
    stopLoss: number;
    stake: number;
    durationTicks: number;
    currency: string;
};

const xmlEscape = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const numberBlock = (value: number) =>
    `<block type="math_number_positive"><field name="NUM">${value}</field></block>`;

const variableField = (id: string, name: string) =>
    `<field name="VAR" id="${id}">${name}</field>`;

const totalProfitComparison = (operator: 'GTE' | 'LTE' | 'LT' | 'GT', value: number) =>
    `<block type="logic_compare"><field name="OP">${operator}</field><value name="A"><block type="total_profit"></block></value><value name="B"><block type="math_number"><field name="NUM">${value}</field></block></value></block>`;

const riskGuard = (takeProfit: number, stopLoss: number) =>
    `<block type="logic_operation"><field name="OP">AND</field>
        <value name="A">${totalProfitComparison('LT', takeProfit)}</value>
        <value name="B"><block type="logic_compare"><field name="OP">GT</field><value name="A"><block type="total_profit"></block></value><value name="B"><block type="math_number"><field name="NUM">${-stopLoss}</field></block></value></block></value>
    </block>`;

const takeProfitStopLossDuringTrade = (takeProfit: number, stopLoss: number) =>
    `<block type="controls_if">
        <value name="IF0">
            <block type="logic_operation"><field name="OP">AND</field>
                <value name="A"><block type="check_sell"></block></value>
                <value name="B"><block type="logic_operation"><field name="OP">OR</field>
                    <value name="A">${totalProfitComparison('GTE', takeProfit)}</value>
                    <value name="B">${totalProfitComparison('LTE', -stopLoss)}</value>
                </block></value>
            </block>
        </value>
        <statement name="DO0"><block type="sell_at_market"></block></statement>
    </block>`;

const afterPurchaseRiskStop = (takeProfit: number, stopLoss: number) =>
    `<block type="controls_if">
        <value name="IF0">${riskGuard(takeProfit, stopLoss)}</value>
        <statement name="DO0"><block type="trade_again"></block></statement>
    </block>`;

const afterPurchaseRecovery = (basePrediction: number, recoveryPrediction: number, takeProfit: number, stopLoss: number) =>
    `<block type="controls_if">
        <mutation else="1"></mutation>
        <value name="IF0"><block type="contract_check_result"><field name="CHECK_RESULT">loss</field></block></value>
        <statement name="DO0"><block type="variables_set">${variableField('ai_prediction', 'AI Prediction')}<value name="VALUE">${numberBlock(recoveryPrediction)}</value></block></statement>
        <statement name="ELSE"><block type="variables_set">${variableField('ai_prediction', 'AI Prediction')}<value name="VALUE">${numberBlock(basePrediction)}</value></block></statement>
        <next>${afterPurchaseRiskStop(takeProfit, stopLoss)}</next>
    </block>`;

export const buildAiStrategyXml = (config: AiBotConfig): string => {
    const { strategy, symbol, entryDigit, takeProfit, stopLoss, stake, durationTicks, currency } = config;
    if (!/^[A-Za-z0-9_]+$/.test(symbol)) throw new Error('Invalid Deriv market symbol.');
    if (!Number.isInteger(entryDigit) || entryDigit < 0 || entryDigit > 9) throw new Error('Entry digit must be between 0 and 9.');
    if (![takeProfit, stopLoss, stake, durationTicks].every(Number.isFinite) || takeProfit <= 0 || stopLoss <= 0 || stake <= 0 || durationTicks < 1 || !Number.isInteger(durationTicks)) {
        throw new Error('Take profit, stop loss, stake and duration must be valid positive numbers.');
    }

    const isOverUnder = strategy === 'OVER2' || strategy === 'UNDER7';
    const basePrediction = strategy === 'OVER2' ? 2 : 7;
    const recoveryPrediction = strategy === 'OVER2' ? 3 : 6;
    const contractType = strategy === 'OVER2' ? 'DIGITOVER' : strategy === 'UNDER7' ? 'DIGITUNDER' : strategy === 'EVEN' ? 'DIGITEVEN' : 'DIGITODD';
    const tradeType = isOverUnder ? 'overunder' : 'evenodd';
    const predictionInput = isOverUnder
        ? `<mutation has_first_barrier="false" has_second_barrier="false" has_prediction="true"></mutation>
            <value name="PREDICTION"><block type="variables_get">${variableField('ai_prediction', 'AI Prediction')}</block></value>`
        : `<mutation has_first_barrier="false" has_second_barrier="false" has_prediction="false"></mutation>`;
    const init = isOverUnder
        ? `<statement name="INITIALIZATION"><block type="variables_set">${variableField('ai_prediction', 'AI Prediction')}<value name="VALUE">${numberBlock(basePrediction)}</value></block></statement>`
        : '';
    const afterPurchase = isOverUnder
        ? afterPurchaseRecovery(basePrediction, recoveryPrediction, takeProfit, stopLoss)
        : afterPurchaseRiskStop(takeProfit, stopLoss);

    const xml = `<xml xmlns="http://www.w3.org/1999/xhtml" collection="false" is_dbot="true">
        ${isOverUnder ? '<variables><variable id="ai_prediction">AI Prediction</variable></variables>' : '<variables></variables>'}
        <block type="trade_definition" x="0" y="0">
            <statement name="TRADE_OPTIONS">
                <block type="trade_definition_market">
                    <field name="MARKET_LIST">synthetic_index</field>
                    <field name="SUBMARKET_LIST">random_index</field>
                    <field name="SYMBOL_LIST">${xmlEscape(symbol)}</field>
                    <next><block type="trade_definition_tradetype">
                        <field name="TRADETYPECAT_LIST">digits</field><field name="TRADETYPE_LIST">${tradeType}</field>
                        <next><block type="trade_definition_contracttype">
                            <field name="TYPE_LIST">${contractType}</field>
                            <next><block type="trade_definition_candleinterval"><field name="CANDLEINTERVAL_LIST">60</field>
                                <next><block type="trade_definition_restartbuysell"><field name="TIME_MACHINE_ENABLED">FALSE</field>
                                    <next><block type="trade_definition_restartonerror"><field name="RESTARTONERROR">TRUE</field></block></next>
                                </block></next>
                            </block></next>
                        </block></next>
                    </block></next>
                </block>
            </statement>
            ${init}
            <statement name="SUBMARKET">
                <block type="trade_definition_tradeoptions">
                    ${predictionInput}
                    <field name="DURATIONTYPE_LIST">t</field>
                    <field name="CURRENCY_LIST">${xmlEscape(currency)}</field>
                    <value name="DURATION">${numberBlock(durationTicks)}</value>
                    <value name="AMOUNT">${numberBlock(stake)}</value>
                </block>
            </statement>
        </block>
        <block type="before_purchase" x="0" y="520">
            <statement name="BEFOREPURCHASE_STACK">
                <block type="controls_if">
                    <value name="IF0"><block type="logic_compare"><field name="OP">EQ</field>
                        <value name="A"><block type="last_digit"></block></value>
                        <value name="B">${numberBlock(entryDigit)}</value>
                    </block></value>
                    <statement name="DO0"><block type="purchase"><field name="PURCHASE_LIST">${contractType}</field></block></statement>
                </block>
            </statement>
        </block>
        <block type="during_purchase" x="650" y="0">
            <statement name="DURING_PURCHASE_STACK">${takeProfitStopLossDuringTrade(takeProfit, stopLoss)}</statement>
        </block>
        <block type="after_purchase" x="650" y="300">
            <statement name="AFTERPURCHASE_STACK">${afterPurchase}</statement>
        </block>
    </xml>`;

    const parsed = new DOMParser().parseFromString(xml, 'application/xml');
    if (parsed.getElementsByTagName('parsererror').length) throw new Error('The generated Blockly XML is not valid XML.');
    const blocks = Array.from(parsed.getElementsByTagName('block'));
    const required = ['trade_definition', 'trade_definition_market', 'trade_definition_tradetype', 'trade_definition_contracttype', 'trade_definition_tradeoptions', 'before_purchase', 'purchase', 'last_digit', 'controls_if', 'logic_compare', 'during_purchase', 'check_sell', 'sell_at_market', 'total_profit', 'after_purchase', 'trade_again', ...(isOverUnder ? ['contract_check_result', 'variables_set', 'variables_get'] : [])];
    const present = new Set(blocks.map(block => block.getAttribute('type')));
    const missing = required.filter(type => !present.has(type));
    if (missing.length) throw new Error(`Generated bot is missing required Deriv blocks: ${missing.join(', ')}`);
    return xml;
};
