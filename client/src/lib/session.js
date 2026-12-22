import { createContext, useContext } from 'react';

export const SessionContext = createContext(null);
export const useSession = () => {
  const s = useContext(SessionContext);
  return {
    ...s,
    zone: s.workspace.timezone,
    isAdmin: s.role === 'OWNER' || s.role === 'ADMIN',
    isLeader: s.role !== 'AGENT',
  };
};
