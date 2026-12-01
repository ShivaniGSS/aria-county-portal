import { forwardRef, type ButtonHTMLAttributes } from 'react'

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost'; icon?: boolean }

export const Button = forwardRef<HTMLButtonElement, Props>(function Button({ variant = 'secondary', icon, className, type = 'button', ...rest }, ref) {
  const cls = ['btn', variant !== 'secondary' && `btn--${variant}`, icon && 'btn--icon', className].filter(Boolean).join(' ')
  return <button ref={ref} type={type} className={cls} {...rest} />
})
