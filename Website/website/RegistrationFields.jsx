// Adapted from CommunityConnect-WebApp src/registration/AnswerField.jsx,
// revision 97ee4514022f331bdc1af375dddb09b2f91b4603.
import React, { useId } from 'react';
import { fieldVisible } from '../functions/registration-model.mjs';
export function AnswerField({ field, value, error, onChange, locked = false }) {
  const id = useId(),
    title = field.label + (field.required ? ' *' : '');
  const [fileError, setFileError] = React.useState('');
  const common = {
    id,
    'aria-describedby': `${id}-help ${id}-error`,
    'aria-invalid': Boolean(error),
    'aria-required': field.required
  };
  const choice = ['radio', 'checkboxes'].includes(field.type);
  return (
    <div className={'registration-answer registration-answer--' + field.type}>
      {choice ? (
        <fieldset {...common}>
          <legend>{title}</legend>
          <p className="registration-help" id={id + '-help'}>
            {field.description}
          </p>
          {field.options.map((option) => (
            <label className="registration-check" key={option}>
              <input
                type={field.type === 'radio' ? 'radio' : 'checkbox'}
                name={id}
                checked={
                  field.type === 'radio'
                    ? value === option
                    : Array.isArray(value) && value.includes(option)
                }
                onChange={(event) =>
                  onChange(
                    field.type === 'radio'
                      ? option
                      : event.target.checked
                        ? [...(value || []), option]
                        : (value || []).filter((item) => item !== option)
                  )
                }
              />
              <span>{option}</span>
            </label>
          ))}
        </fieldset>
      ) : (
        <>
          <label htmlFor={id}>{title}</label>
          <p className="registration-help" id={id + '-help'}>
            {field.description}
          </p>
          {field.type === 'textarea' ? (
            <textarea
              {...common}
              value={value || ''}
              maxLength={2000}
              onChange={(event) => onChange(event.target.value)}
            />
          ) : field.type === 'select' ? (
            <select
              {...common}
              value={value || ''}
              onChange={(event) => onChange(event.target.value)}
            >
              <option value="">Choose an option</option>
              {field.options.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          ) : field.type === 'consent' ? (
            <>
              <p className="registration-terms">{field.terms}</p>
              <label className="registration-check">
                <input
                  {...common}
                  type="checkbox"
                  checked={value === true}
                  onChange={(event) => onChange(event.target.checked)}
                />
                I agree to these terms and conditions
              </label>
            </>
          ) : field.type === 'image' ? (
            <>
              <input
                {...common}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (!file) {
                    onChange(null);
                    return;
                  }
                  if (
                    file.size > 5 * 1024 * 1024 ||
                    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)
                  ) {
                    setFileError('Choose a PNG, JPEG or WebP image up to 5 MB.');
                    onChange(null);
                    return;
                  }
                  setFileError('');
                  const reader = new FileReader();
                  reader.onload = () =>
                    onChange({
                      name: file.name,
                      type: file.type,
                      data: String(reader.result).split(',')[1]
                    });
                  reader.onerror = () => setFileError('This image could not be read.');
                  reader.readAsDataURL(file);
                }}
              />
              {value?.name && (
                <p>
                  Selected: {value.name}{' '}
                  <button type="button" onClick={() => onChange(null)}>
                    Remove
                  </button>
                </p>
              )}
              {fileError && <p role="alert">{fileError}</p>}
            </>
          ) : field.type === 'document' ? (
            <>
              <input
                {...common}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (!file) {
                    onChange(null);
                    return;
                  }
                  if (
                    file.size > 5 * 1024 * 1024 ||
                    file.type !== 'application/pdf' ||
                    !/\.pdf$/i.test(file.name)
                  ) {
                    setFileError('Choose a PDF document up to 5 MB.');
                    onChange(null);
                    return;
                  }
                  setFileError('');
                  const reader = new FileReader();
                  reader.onload = () =>
                    onChange({
                      name: file.name,
                      type: file.type,
                      data: String(reader.result).split(',')[1]
                    });
                  reader.onerror = () => setFileError('This PDF could not be read.');
                  reader.readAsDataURL(file);
                }}
              />
              {value?.name && (
                <p>
                  Selected: {value.name}{' '}
                  <button type="button" onClick={() => onChange(null)}>
                    Remove
                  </button>
                </p>
              )}
              {fileError && <p role="alert">{fileError}</p>}
            </>
          ) : (
            <>
              <input
                {...common}
                type={
                  { email: 'email', phone: 'tel', number: 'number', date: 'date' }[field.type] ||
                  'text'
                }
                step={field.type === 'number' ? 'any' : undefined}
                value={value ?? ''}
                maxLength={2000}
                readOnly={locked}
                onChange={(event) => {
                  if (!locked) onChange(event.target.value);
                }}
              />
              {locked && (
                <small className="registration-verified-note">
                  This contact was verified for your competition entry.
                </small>
              )}
            </>
          )}
        </>
      )}
      <p id={id + '-error'} role={error ? 'alert' : undefined}>
        {error || ''}
      </p>
    </div>
  );
}
export default function RegistrationFields({
  fields,
  answers,
  errors = {},
  lockedValues = {},
  onChange
}) {
  return fields
    .filter((field) => fieldVisible(field, answers))
    .map((field) => (
      <AnswerField
        key={field.id}
        field={field}
        value={answers[field.id]}
        error={errors[field.id]}
        locked={Object.hasOwn(lockedValues, field.id)}
        onChange={(value) => onChange(field.id, value)}
      />
    ));
}
