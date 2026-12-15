import { AppShell } from '@layout/AppShell';
import { router } from './Router';
import { store } from '@core/Store';
import { logger } from '@core/Logger';
export class App {
  constructor() { this.container = document.getElementById('app'); this.init(); }
  init() {
    logger.info('Iniciando CTI AR Studio...');
    document.documentElement.setAttribute('data-theme', store.get('theme'));
    this.container.appendChild(AppShell());
    logger.success('CTI AR Studio iniciado correctamente');
  }
}