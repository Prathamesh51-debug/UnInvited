import { createRoot } from 'react-dom/client';
import { ConsoleRoot } from './ConsoleApp';
import { bootstrapSession } from './consoleApi';
import '../theme.css';
import '../styles.css';
import './console.css';

const root = document.getElementById('root');
if (root) {
  void bootstrapSession({
    fetch: (...a) => fetch(...a),
    storage: window.sessionStorage,
    location: window.location,
    history: window.history,
  }).then((result) => {
    createRoot(root).render(<ConsoleRoot initialSession={result.session} />);
  });
}
