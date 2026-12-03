// Ввод OTP: адаптация React-компонента mishanaer/password (6 ячеек, анимация цифр,
// маска-«звёздочка», бегущая рамка фокуса, shake при ошибке) на чистом JS.
(function () {
  const MASK_SYMBOL = '✳';

  class OtpInput {
    constructor({ root, length = 6, mask = true, onChange, onComplete } = {}) {
      this.root = root;
      this.length = length;
      this.mask = mask;
      this.onChange = onChange || (() => {});
      this.onComplete = onComplete || (() => {});
      this.values = new Array(length).fill('');
      this.disabled = false;

      this.build();
    }

    build() {
      this.root.classList.add('otp-input');
      this.root.setAttribute('role', 'group');
      this.root.setAttribute('aria-label', 'Код подтверждения');

      this.cells = [];
      this.inputs = [];

      for (let index = 0; index < this.length; index += 1) {
        const cell = document.createElement('div');
        cell.className = 'otp-cell';

        const digit = document.createElement('span');
        digit.className = 'otp-cell__digit is-placeholder';
        digit.textContent = '0';

        const input = document.createElement('input');
        input.className = 'otp-cell__field';
        input.type = 'text';
        input.inputMode = 'numeric';
        input.autocomplete = index === 0 ? 'one-time-code' : 'off';
        input.maxLength = 1;
        input.setAttribute('aria-label', `Цифра ${index + 1}`);

        input.addEventListener('input', (event) => this.handleInput(index, event));
        input.addEventListener('keydown', (event) => this.handleKeydown(index, event));
        input.addEventListener('paste', (event) => this.handlePaste(index, event));
        input.addEventListener('focus', () => this.setActive(index));
        input.addEventListener('blur', () => cell.classList.remove('is-active'));

        cell.append(digit, input);
        this.root.append(cell);

        // Разделитель после третьей ячейки — как в референсе.
        if (this.length === 6 && index === 2) {
          const separator = document.createElement('span');
          separator.className = 'otp-separator';
          separator.setAttribute('aria-hidden', 'true');
          this.root.append(separator);
        }

        this.cells.push({ cell, digit });
        this.inputs.push(input);
      }
    }

    /* ---------- отрисовка ---------- */

    renderCell(index) {
      const { digit } = this.cells[index];
      const value = this.values[index];

      if (!value) {
        digit.textContent = '0';
        digit.classList.add('is-placeholder');
        digit.classList.remove('is-value', 'is-mask');
        return;
      }

      digit.classList.remove('is-placeholder');
      if (this.mask) {
        digit.textContent = MASK_SYMBOL;
        digit.classList.add('is-mask');
      } else {
        digit.textContent = value;
        digit.classList.remove('is-mask');
      }
      digit.classList.add('is-value');

      // Перезапуск анимации появления цифры.
      digit.style.animation = 'none';
      void digit.offsetWidth;
      digit.style.animation = '';
    }

    setActive(index) {
      this.cells.forEach((item, position) => {
        item.cell.classList.toggle('is-active', position === index);
      });
    }

    /* ---------- ввод ---------- */

    handleInput(index, event) {
      if (this.disabled) {
        event.target.value = '';
        return;
      }

      const digit = event.target.value.replace(/\D/g, '').slice(-1);
      event.target.value = '';
      if (!digit) {
        return;
      }

      this.values[index] = digit;
      this.renderCell(index);
      this.emit();

      if (index < this.length - 1) {
        this.inputs[index + 1].focus();
      }
    }

    handleKeydown(index, event) {
      if (this.disabled) {
        event.preventDefault();
        return;
      }

      if (event.key === 'Backspace') {
        event.preventDefault();
        if (this.values[index]) {
          this.values[index] = '';
          this.renderCell(index);
        } else if (index > 0) {
          this.values[index - 1] = '';
          this.renderCell(index - 1);
          this.inputs[index - 1].focus();
        }
        this.emit();
        return;
      }

      if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault();
        this.inputs[index - 1].focus();
        return;
      }

      if (event.key === 'ArrowRight' && index < this.length - 1) {
        event.preventDefault();
        this.inputs[index + 1].focus();
        return;
      }

      if (event.key === 'Delete') {
        event.preventDefault();
        this.values[index] = '';
        this.renderCell(index);
        this.emit();
        return;
      }

      if (!/^\d$/.test(event.key)) {
        event.preventDefault();
      }
    }

    handlePaste(index, event) {
      if (this.disabled) {
        event.preventDefault();
        return;
      }

      const text = (event.clipboardData || window.clipboardData).getData('text');
      const digits = String(text).replace(/\D/g, '');
      if (!digits) {
        return;
      }

      event.preventDefault();
      this.fillFrom(index, digits.slice(0, this.length - index));
    }

    fillFrom(index, digits) {
      let position = index;
      for (const digit of digits) {
        if (position >= this.length) {
          break;
        }
        this.values[position] = digit;
        this.renderCell(position);
        position += 1;
      }

      this.emit();
      this.inputs[Math.min(position, this.length - 1)].focus();
    }

    emit() {
      const value = this.getValue();
      this.onChange(value);
      if (value.length === this.length) {
        this.onComplete(value);
      }
    }

    /* ---------- API ---------- */

    getValue() {
      return this.values.join('');
    }

    setValue(value) {
      const digits = String(value).replace(/\D/g, '').slice(0, this.length);
      this.values = new Array(this.length).fill('');
      digits.split('').forEach((digit, index) => {
        this.values[index] = digit;
      });
      this.cells.forEach((_, index) => this.renderCell(index));
      this.emit();
    }

    clear() {
      this.values = new Array(this.length).fill('');
      this.cells.forEach((_, index) => this.renderCell(index));
      this.setError(false);
      this.onChange('');
    }

    focus() {
      const firstEmpty = this.values.findIndex((value) => !value);
      this.inputs[firstEmpty === -1 ? this.length - 1 : firstEmpty].focus();
    }

    setDisabled(disabled) {
      this.disabled = disabled;
      this.inputs.forEach((input) => {
        input.disabled = disabled;
      });
      this.root.classList.toggle('is-disabled', disabled);
    }

    setError(state) {
      this.root.classList.toggle('is-error', Boolean(state));
      if (state) {
        this.root.classList.remove('is-shaking');
        void this.root.offsetWidth;
        this.root.classList.add('is-shaking');
      }
    }

    setVerifying(state) {
      this.root.classList.toggle('is-verifying', Boolean(state));
    }

    setMask(mask) {
      this.mask = Boolean(mask);
      this.cells.forEach((_, index) => this.renderCell(index));
    }
  }

  window.OtpInput = OtpInput;
})();
