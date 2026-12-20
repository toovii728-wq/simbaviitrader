import React from 'react';
import './matches.scss';

const Matches = () => (
    <section className='matches-page'>
        <header className='matches-page__header'>
            <div>
                <h2>Matches Prediction</h2>
                <p>Analyze live market digits and review match predictions.</p>
            </div>
            <span className='matches-page__mode'>MANUAL MODE</span>
        </header>
        <div className='matches-page__panel'>
            <h3>Prediction: Matches</h3>
            <p>The Matches prediction workspace is ready for its live analysis engine.</p>
            <p className='matches-page__notice'>Manual trading only. No trades are placed automatically.</p>
        </div>
    </section>
);

export default Matches;
