export function PageHeading({ label, title, description }: { label?: string; title: string; description: string }) {
  return <div className="page-heading">
    {label && <p className="eyebrow">{label}</p>}
    <h1>{title}</h1>
    <p>{description}</p>
  </div>;
}
