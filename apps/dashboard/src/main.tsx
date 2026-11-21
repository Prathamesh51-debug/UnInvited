import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createApi } from './api';
import './theme.css';
import './styles.css';

const root = document.getElementById('root');
if (root) createRoot(root).render(<App api={createApi()} />);
