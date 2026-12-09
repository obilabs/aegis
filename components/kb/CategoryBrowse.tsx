import Link from 'next/link'
import { Fragment } from 'react'
import type { CategoryCard, CategoryCrumb } from '@/lib/kb-category-browse'

/** "Knowledge Base / Parent / Child / This category", each level a link. */
export function CategoryPath({
  homeHref,
  categoryHref,
  path,
  current,
}: {
  homeHref: string
  categoryHref: (slug: string) => string
  path: CategoryCrumb[]
  current: string
}) {
  return (
    <nav aria-label="Category path" className="flex flex-wrap items-center gap-2 text-sm text-slate-400">
      <Link href={homeHref} className="hover:text-brand-400 transition-colors">
        Knowledge Base
      </Link>
      {path.map((crumb) => (
        <Fragment key={crumb.slug}>
          <span aria-hidden="true">/</span>
          <Link href={categoryHref(crumb.slug)} className="hover:text-brand-400 transition-colors">
            {crumb.name}
          </Link>
        </Fragment>
      ))}
      <span aria-hidden="true">/</span>
      <span className="text-white" aria-current="page">
        {current}
      </span>
    </nav>
  )
}

/** Sub-category tiles; renders nothing when there are none. */
export function SubcategoryTiles({
  cards,
  categoryHref,
}: {
  cards: CategoryCard[]
  categoryHref: (slug: string) => string
}) {
  if (cards.length === 0) return null
  return (
    <section aria-labelledby="kb-subcategories">
      <h2 id="kb-subcategories" className="text-sm font-semibold text-slate-300 mb-3">
        Sub-categories
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3" data-testid="kb-subcategories">
        {cards.map((c) => (
          <Link
            key={c.id}
            href={categoryHref(c.slug)}
            className="flex items-start gap-3 bg-slate-900 rounded-xl border border-slate-800 p-4 hover:border-brand-500/50 transition-colors group"
          >
            <span className="text-2xl leading-none" aria-hidden="true">
              {c.icon || '📁'}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-white group-hover:text-brand-400 transition-colors">
                {c.name}
              </span>
              {c.description && <span className="block text-xs text-slate-400 mt-1 line-clamp-2">{c.description}</span>}
              <span className="block text-xs text-slate-500 mt-1">
                {c.article_count} article{c.article_count !== 1 ? 's' : ''}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  )
}
