import { createElement } from '@utils/dom';
import { signIn, translateAuthError } from '@services/auth';
import {
  validateEmail,
  validatePassword,
  resolveRedirectTarget
} from './authValidation';

const createField = ({ id, label, type, autocomplete, placeholder }) => {
  const field = createElement('div', { classNames: ['auth-field'] });
  const labelEl = createElement('label', {
    classNames: ['auth-field__label'],
    attributes: { for: id },
    content: label
  });
  const input = createElement('input', {
    classNames: ['auth-field__input'],
    attributes: {
      id,
      name: id,
      type,
      autocomplete,
      placeholder,
      required: 'required',
      'aria-describedby': `${id}-error`
    }
  });
  const error = createElement('p', {
    classNames: ['auth-field__error'],
    attributes: { id: `${id}-error`, role: 'alert' },
    content: ''
  });
  error.hidden = true;
  field.append(labelEl, input, error);
  return { field, input, error };
};

const setFieldError = (field, message) => {
  field.error.textContent = message || '';
  field.error.hidden = !message;
  if (message) {
    field.input.setAttribute('aria-invalid', 'true');
  } else {
    field.input.removeAttribute('aria-invalid');
  }
};

export function Login() {
  const page = createElement('div', { classNames: ['auth-page'] });
  const card = createElement('section', {
    classNames: ['auth-card'],
    attributes: { 'aria-labelledby': 'login-title' }
  });

  const brand = createElement('div', { classNames: ['auth-brand'] });
  brand.append(
    createElement('img', {
      classNames: ['auth-brand__logo'],
      attributes: { src: '/logo.png', alt: 'CTI AR Studio' }
    }),
    createElement('span', { classNames: ['auth-brand__name'], content: 'CTI AR Studio' })
  );

  const heading = createElement('div', { classNames: ['auth-card__heading'] });
  heading.append(
    createElement('h1', {
      classNames: ['auth-card__title'],
      attributes: { id: 'login-title' },
      content: 'Iniciar sesión'
    }),
    createElement('p', {
      classNames: ['auth-card__subtitle'],
      content: 'Accede a tu cuenta para gestionar tus experiencias de Realidad Aumentada.'
    })
  );

  const form = createElement('form', {
    classNames: ['auth-form'],
    attributes: { novalidate: 'novalidate' }
  });

  const emailField = createField({
    id: 'login-email',
    label: 'Email',
    type: 'email',
    autocomplete: 'email',
    placeholder: 'tu@email.com'
  });
  const passwordField = createField({
    id: 'login-password',
    label: 'Contraseña',
    type: 'password',
    autocomplete: 'current-password',
    placeholder: 'Tu contraseña'
  });

  const alert = createElement('div', {
    classNames: ['auth-alert', 'auth-alert--error'],
    attributes: { role: 'alert', 'aria-live': 'assertive' },
    content: ''
  });
  alert.hidden = true;

  const submitBtn = createElement('button', {
    classNames: ['btn', 'btn--primary', 'auth-submit'],
    attributes: { type: 'submit' },
    content: 'Iniciar sesión'
  });

  // Acceso controlado: no hay registro público. Solo solicitud de cuenta.
  const footer = createElement('p', {
    classNames: ['auth-card__footer'],
    content: '¿No tienes acceso? '
  });
  footer.appendChild(createElement('a', {
    classNames: ['auth-link', 'auth-link--request'],
    attributes: { href: 'mailto:tuemail@ejemplo.com' },
    content: 'Solicita una cuenta'
  }));

  form.append(emailField.field, passwordField.field, alert, submitBtn, footer);

  card.append(brand, heading, form);
  page.appendChild(card);

  let submitting = false;

  const clearAlert = () => {
    alert.hidden = true;
    alert.textContent = '';
  };

  const setSubmitting = (value) => {
    submitting = value;
    submitBtn.disabled = value;
    submitBtn.setAttribute('aria-busy', value ? 'true' : 'false');
    submitBtn.textContent = value ? 'Iniciando sesión...' : 'Iniciar sesión';
  };

  emailField.input.addEventListener('input', () => {
    setFieldError(emailField, '');
    clearAlert();
  });
  passwordField.input.addEventListener('input', () => {
    setFieldError(passwordField, '');
    clearAlert();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;

    const email = emailField.input.value.trim();
    const password = passwordField.input.value;

    const emailError = validateEmail(email);
    const passwordError = validatePassword(password);
    setFieldError(emailField, emailError);
    setFieldError(passwordField, passwordError);
    clearAlert();

    if (emailError || passwordError) {
      (emailError ? emailField.input : passwordField.input).focus();
      return;
    }

    setSubmitting(true);
    try {
      const { data, error } = await signIn(email, password);
      if (error) {
        if (!form.isConnected) return;
        alert.textContent = translateAuthError(error);
        alert.hidden = false;
        return;
      }
      if (!data || !data.user) {
        if (!form.isConnected) return;
        alert.textContent = 'No se pudo iniciar sesión. Inténtalo de nuevo.';
        alert.hidden = false;
        return;
      }
      // El Router también reacciona al cambio de usuario; aquí se navega
      // directamente para conservar el destino solicitado (?redirect=...).
      window.location.hash = resolveRedirectTarget('/dashboard');
    } catch (error) {
      if (!form.isConnected) return;
      alert.textContent = translateAuthError(error);
      alert.hidden = false;
    } finally {
      if (form.isConnected) setSubmitting(false);
    }
  });

  return page;
}
