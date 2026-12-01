import { createContext, useContext, useState } from 'react';

const CompanyCtx = createContext(['', () => {}]);

/** DSV is the combined view; AS, CL and Shared are the individual company inventories. */
export function CompanyProvider({ children }) {
  const [company, setCompanyState] = useState(() => {
    try {
      const saved = localStorage.getItem('am.company');
      return saved === 'DSV' ? '' : saved || '';
    } catch {
      return '';
    }
  });
  const setCompany = (c) => {
    setCompanyState(c);
    try {
      localStorage.setItem('am.company', c);
    } catch {
      /* ignore */
    }
  };
  return <CompanyCtx.Provider value={[company, setCompany]}>{children}</CompanyCtx.Provider>;
}

export const useCompany = () => useContext(CompanyCtx);
