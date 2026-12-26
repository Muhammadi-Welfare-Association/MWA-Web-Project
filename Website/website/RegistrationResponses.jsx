import React, { useEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { money } from '../functions/registration-model.mjs';
import {
  displayAnswer,
  familyResponses,
  receivedAt,
  responseName,
  responseSections,
  tableColumns
} from '../functions/registration-response-model.mjs';
const hasFee = (row) => row.family?.fee > 0;
/** The columns for this form: name, the officer's own choices, family details, then the date. */
export function responseTableColumns(form, rows) {
  const family = !!form.children || rows.some((row) => row.family),
    fee = form.children?.fee > 0 || rows.some(hasFee);
  return [
    { key: 'name', label: 'Name' },
    ...tableColumns(form).map((field) => ({
      key: 'field:' + field.id,
      label: field.label,
      field
    })),
    ...(family ? [{ key: 'family', label: 'Family' }] : []),
    ...(fee ? [{ key: 'fee', label: 'Fee' }] : []),
    { key: 'received', label: 'Received' }
  ];
}
function cell(column, row) {
  if (column.field) {
    // The response keeps its own copy of the question, from when it was sent.
    const field = row.fields.find((item) => item.id === column.field.id),
      answer = field && displayAnswer(field, row);
    return !answer || answer === 'Not answered' || answer === 'Not applicable' ? (
      <span className="response-blank" aria-label={answer || 'Not asked'}>
        –
      </span>
    ) : (
      <span className="response-clamp">{answer}</span>
    );
  }
  if (column.key === 'family')
    return row.family ? (
      <>
        Child {row.family.child} of {row.family.children}
        <small>{row.family.reference}</small>
      </>
    ) : (
      <span className="response-blank">–</span>
    );
  if (column.key === 'fee')
    return hasFee(row) ? money(row.family.fee) : <span className="response-blank">–</span>;
  // Day first and the time beneath it, to keep the column narrow.
  const [day, time] = receivedAt(row.createdAt).split(', ');
  return (
    <>
      {day}
      <small>{time}</small>
    </>
  );
}
export function ResponsesTable({ form, rows, sort, disabled, onSort, onOpen }) {
  const columns = responseTableColumns(form, rows);
  return (
    <>
      <label className="response-sort">
        Sort by
        <select
          value={(sort.key || 'received') + (sort.descending ? ':down' : ':up')}
          disabled={disabled}
          onChange={(event) => {
            const at = event.target.value.lastIndexOf(':');
            onSort({
              key: event.target.value.slice(0, at),
              descending: event.target.value.endsWith(':down')
            });
          }}
        >
          {columns.flatMap((column) =>
            (column.key === 'received' ? [true, false] : [false, true]).map((descending) => (
              <option
                key={column.key + descending}
                value={column.key + (descending ? ':down' : ':up')}
              >
                {column.label}:{' '}
                {column.key === 'received'
                  ? descending
                    ? 'newest first'
                    : 'oldest first'
                  : descending
                    ? 'Z to A'
                    : 'A to Z'}
              </option>
            ))
          )}
        </select>
      </label>
      <div className="response-table-wrap">
        <table className="response-table">
          <thead>
            <tr>
              {columns.map((column) => {
                const current = sort.key === column.key;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={current ? (sort.descending ? 'descending' : 'ascending') : undefined}
                  >
                    <button
                      type="button"
                      disabled={disabled}
                      title={'Sort by ' + column.label}
                      onClick={() =>
                        onSort({
                          key: column.key,
                          descending: current ? !sort.descending : column.key === 'received'
                        })
                      }
                    >
                      <span className="response-clamp">{column.label}</span>
                      {current &&
                        (sort.descending ? (
                          <ArrowDown size={14} aria-hidden="true" />
                        ) : (
                          <ArrowUp size={14} aria-hidden="true" />
                        ))}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} onClick={() => !disabled && onOpen(row.id)}>
                {columns.map((column) =>
                  column.key === 'name' ? (
                    <th key="name" scope="row">
                      <button
                        type="button"
                        disabled={disabled}
                        aria-haspopup="dialog"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpen(row.id);
                        }}
                      >
                        {responseName(row)}
                      </button>
                      <small>{row.reference}</small>
                    </th>
                  ) : (
                    <td key={column.key} data-label={column.label}>
                      <div>{cell(column, row)}</div>
                    </td>
                  )
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
/** The full response over the page. `children` replaces the answers while an officer is editing. */
export function ResponseCard({
  response,
  rows,
  position,
  total,
  more,
  busy,
  viewer,
  error,
  notice,
  children,
  onClose,
  onOpen,
  onPrevious,
  onNext,
  onLoadFamily,
  onEdit,
  onPdf,
  onImage
}) {
  const dialog = useRef(null),
    body = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element?.open) element?.showModal?.();
    return () => element?.close?.();
  }, []);
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [response.id, !!children]);
  const family = familyResponses(rows, response),
    name = responseName(response);
  return (
    <dialog
      ref={dialog}
      className="response-card"
      aria-labelledby="response-card-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === dialog.current) onClose();
      }}
    >
      <div className="response-card-frame">
        <div className="response-card-head">
          <div>
            <h2 id="response-card-title">{name}</h2>
            <p>
              {response.reference} &middot; Received {receivedAt(response.createdAt)}
            </p>
          </div>
          <button
            type="button"
            className="response-card-close"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="response-card-body" ref={body} tabIndex={-1}>
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {children || (
            <>
              {response.family && (
                <section className="response-family" aria-label="Family">
                  <p>
                    <strong>
                      Child {response.family.child} of {response.family.children}
                    </strong>{' '}
                    &middot; Family reference {response.family.reference}
                    {hasFee(response) && (
                      <>
                        {' '}
                        &middot; Fee for this child <strong>
                          {money(response.family.fee)}
                        </strong>{' '}
                        (family total {money(response.family.total)})
                      </>
                    )}
                  </p>
                  {response.family.children > 1 && (
                    <div>
                      {family.map((row) => (
                        <button
                          key={row.id}
                          type="button"
                          className="response-sibling"
                          aria-current={row.id === response.id ? 'true' : undefined}
                          disabled={busy}
                          onClick={() => onOpen(row.id)}
                        >
                          {responseName(row)}
                        </button>
                      ))}
                      {family.length < response.family.children && more && (
                        <button
                          type="button"
                          className="response-sibling"
                          disabled={busy}
                          onClick={onLoadFamily}
                        >
                          Show the rest of this family
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )}
              {response.editedAt && (
                <p className="response-note">
                  Corrected by MWA {receivedAt(response.editedAt)} &middot; Edit{' '}
                  {response.editRevision}
                </p>
              )}
              {responseSections(response).map((section) => (
                <section key={section.title} className="response-section">
                  <h3>{section.title}</h3>
                  <dl>
                    {section.fields.map((field) => {
                      const answer = displayAnswer(field, response),
                        blank = answer === 'Not answered' || answer === 'Not applicable',
                        wide =
                          field.type === 'consent' ||
                          field.type === 'textarea' ||
                          answer.length > 60 ||
                          field.label.length > 80;
                      return (
                        <div key={field.id} className={wide ? 'is-wide' : undefined}>
                          <dt>{field.label}</dt>
                          <dd className={blank ? 'response-blank' : undefined}>
                            {answer}
                            {field.type === 'image' &&
                              !viewer &&
                              response.answers[field.id]?.fileId && (
                                <button
                                  type="button"
                                  className="btn alt small"
                                  onClick={() =>
                                    onImage(field.id, response.answers[field.id]?.name)
                                  }
                                >
                                  Download private image
                                </button>
                              )}
                            {field.type === 'consent' && field.terms && (
                              <details>
                                <summary>Read the terms</summary>
                                <p>{field.terms}</p>
                              </details>
                            )}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </section>
              ))}
              <p className="response-note">
                {response.formTitle} &middot; Form revision {response.revision}
              </p>
            </>
          )}
        </div>
        {!children && (
          <div className="response-card-foot">
            <div className="response-card-move">
              <button
                type="button"
                className="btn alt small"
                aria-label="Previous response"
                disabled={busy || position <= 1}
                onClick={onPrevious}
              >
                <ChevronLeft size={16} aria-hidden="true" /> <span>Previous</span>
              </button>
              <span>
                {position} of {total}
                {more && '+'}
              </span>
              <button
                type="button"
                className="btn alt small"
                aria-label="Next response"
                disabled={busy || (position >= total && !more)}
                onClick={onNext}
              >
                <span>Next</span> <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="response-card-tools">
              {!viewer && (
                <button type="button" className="btn alt small" disabled={busy} onClick={onEdit}>
                  Edit<span>&nbsp;response</span>
                </button>
              )}
              <button type="button" className="btn small" disabled={busy} onClick={onPdf}>
                <span>Download&nbsp;</span>PDF
              </button>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
