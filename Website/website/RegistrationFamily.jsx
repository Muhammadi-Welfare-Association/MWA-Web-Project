import React, { useEffect, useRef } from 'react';
import {
  childName,
  fieldVisible,
  money,
  totalFee,
  validateFamily
} from '../functions/registration-model.mjs';
import RegistrationFields from './RegistrationFields.jsx';
// Several children on one form (#442): family questions once, then a section for each child.
export const newChild = () => ({ key: crypto.randomUUID(), answers: {} });
/** Drops answers to questions that are no longer shown. */
function shown(fields, answers, own) {
  const kept = { ...own };
  for (const field of fields)
    if (field.perChild && !fieldVisible(field, { ...answers, ...kept })) delete kept[field.id];
  return kept;
}
export const pruneChildren = (fields, answers, children) =>
  children.map((child) => ({ ...child, answers: shown(fields, answers, child.answers) }));
/** What to put right, in words that name the child; null when everything is complete. */
export function familyProblems(form, answers, children) {
  const errors = validateFamily(
      form.fields,
      answers,
      children.map((child) => child.answers),
      form.children.max
    ),
    where = [
      ...(Object.keys(errors.family).length ? ['the family details'] : []),
      ...errors.children.flatMap((list, index) => {
        if (!Object.keys(list).length) return [];
        const name = childName(form.fields, children[index].answers);
        return ['Child ' + (index + 1) + (name ? ' (' + name + ')' : '')];
      })
    ];
  return where.length
    ? {
        ...errors,
        message: 'Check the highlighted answers in ' + where.join(', ') + ' before submitting.'
      }
    : null;
}
export function FeeTotal({ settings, count }) {
  if (!settings?.fee) return null;
  return (
    <p className="registration-fee" role="status">
      <span>
        Fee: {count} {count === 1 ? 'child' : 'children'} &times; {money(settings.fee)} =
      </span>{' '}
      <strong>{money(totalFee(settings.fee, count))}</strong>
      {settings.feeNote && <small>{settings.feeNote}</small>}
    </p>
  );
}
export default function RegistrationFamily({
  form,
  answers,
  family: children,
  errors = {},
  childErrors = [],
  onChange,
  onChildren
}) {
  const at = form.fields.findIndex((field) => field.perChild),
    before = form.fields.filter((field, index) => !field.perChild && index < at),
    after = form.fields.filter((field, index) => !field.perChild && index > at),
    each = form.fields.filter((field) => field.perChild),
    max = form.children?.max || 5,
    headings = useRef(new Map()),
    focus = useRef(null);
  useEffect(() => {
    if (focus.current) headings.current.get(focus.current)?.focus();
    focus.current = null;
  });
  const change = (key, id, value) =>
    onChildren(
      children.map((child) =>
        child.key === key
          ? { ...child, answers: shown(form.fields, answers, { ...child.answers, [id]: value }) }
          : child
      )
    );
  return (
    <>
      <RegistrationFields fields={before} answers={answers} errors={errors} onChange={onChange} />
      {children.map((child, index) => {
        const name = childName(form.fields, child.answers),
          title = 'Child ' + (index + 1);
        return (
          <section
            className="registration-child"
            key={child.key}
            aria-labelledby={'child-' + child.key}
          >
            <div className="registration-child-head">
              <h2
                id={'child-' + child.key}
                tabIndex={-1}
                ref={(node) => {
                  if (node) headings.current.set(child.key, node);
                  else headings.current.delete(child.key);
                }}
              >
                {title}
                {name && <span>{name}</span>}
              </h2>
              {children.length > 1 && (
                <button
                  type="button"
                  className="btn alt small"
                  aria-label={'Remove ' + title + (name ? ', ' + name : '')}
                  onClick={() => {
                    if (
                      Object.keys(child.answers).length &&
                      !confirm('Remove ' + (name || title) + ' from this form?')
                    )
                      return;
                    focus.current = children[index ? index - 1 : 1].key;
                    onChildren(
                      children.filter((item) => item.key !== child.key),
                      index
                    );
                  }}
                >
                  Remove
                </button>
              )}
            </div>
            {/* Checked beside the family's answers, because a question may depend on one of them. */}
            <RegistrationFields
              fields={each}
              answers={{ ...answers, ...child.answers }}
              errors={childErrors[index]}
              onChange={(id, value) => change(child.key, id, value)}
            />
          </section>
        );
      })}
      <div className="registration-child-add">
        <button
          type="button"
          className="btn alt"
          disabled={children.length >= max}
          onClick={() => {
            const child = newChild();
            focus.current = child.key;
            onChildren([...children, child]);
          }}
        >
          + Add another child
        </button>
        {children.length >= max && (
          <p>This form takes up to {max} children. Send another form for more.</p>
        )}
      </div>
      <FeeTotal settings={form.children} count={children.length} />
      <RegistrationFields fields={after} answers={answers} errors={errors} onChange={onChange} />
    </>
  );
}
