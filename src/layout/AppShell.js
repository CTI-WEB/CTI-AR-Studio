import { createElement } from '@utils/dom';
import { Header } from './Header';
import { Sidebar } from './Sidebar';
import { Main } from './Main';
import { Footer } from './Footer';
export function AppShell() {
  const shell = createElement('div', { classNames: ['app-shell'] });
  shell.appendChild(Sidebar());
  shell.appendChild(Header());
  shell.appendChild(Main());
  shell.appendChild(Footer());
  return shell;
}