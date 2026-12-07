import { createRoot } from 'react-dom/client';
import { CircleDot, Globe } from 'lucide-react';
import Scenarios from './Scenarios';
import './style.css';

function App() {
  return <><header><div className="wrap top"><b className="brand"><Globe/> LoadSphere</b><span className="divider"/>Routing console<span className="env"><CircleDot size={15}/> Local environment</span></div></header>
    <main className="wrap"><Scenarios/></main>
  </>;
}
createRoot(document.getElementById('root')!).render(<App/>);
