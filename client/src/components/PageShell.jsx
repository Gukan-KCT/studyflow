export default function PageShell({ title, description, actions, children, className = '', tour }) {
  return (
    <div className={`mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 ${className}`}>
      {(title || actions) && (
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3" data-tour={tour}>
          <div>
            {title && <h1 className="text-xl font-bold tracking-tight text-slate-900">{title}</h1>}
            {description && <p className="mt-1 text-sm text-slate-500">{description}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  );
}
//
