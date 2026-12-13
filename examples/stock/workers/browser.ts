import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { StockObservation } from './frontend.ts';
const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing.');
createRoot(root).render(createElement(StockObservation));
