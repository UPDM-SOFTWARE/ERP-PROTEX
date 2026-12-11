import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useActivity, ACTIVITY_TYPES } from './ActivityContext';
import { useAuth } from './AuthContext';
import { io } from 'socket.io-client';
import { apiFetch, BACKEND_ORIGIN } from '../utils/apiClient';

const FinanceContext = createContext(null);

export function FinanceProvider({ children }) {
  const { logActivity } = useActivity();
  const { token, user } = useAuth();
  
  const [cards, setCards] = useState([]);
  const [movements, setMovements] = useState([]);
  const [expectedExpenses, setExpectedExpenses] = useState([]);
  const [receivables, setReceivables] = useState([]);
  const [payables, setPayables] = useState([]);
  const [clients, setClients] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [editingInvoice, setEditingInvoice] = useState(null);
  const [budgets, setBudgets] = useState([]);
  const [budgetCardIds, setBudgetCardIds] = useState([]);
  const [loading, setLoading] = useState(true);

  const apiCall = useCallback(
    (endpoint, options = {}) => apiFetch(endpoint, { ...options, token }),
    [token]
  );

  const fetchResources = useCallback((resources = ['all']) => {
    const fetchAll = !Array.isArray(resources) || resources.includes('all');
    const tasks = [];

    if (fetchAll || resources.includes('cards')) {
      tasks.push(
        apiCall('/cards').then((c) => {
          setCards(c);
          setBudgetCardIds((prev) => (prev.length === 0 ? c.map((card) => card.id) : prev));
        })
      );
    }
    if (fetchAll || resources.includes('movements')) {
      tasks.push(apiCall('/movements').then(setMovements));
    }
    if (fetchAll || resources.includes('clients')) {
      tasks.push(apiCall('/clients').then(setClients));
    }
    if (fetchAll || resources.includes('budgets')) {
      tasks.push(apiCall('/budgets').then(setBudgets));
    }
    if (fetchAll || resources.includes('documents')) {
      tasks.push(apiCall('/documents').then(setDocuments));
    }
    if (fetchAll || resources.includes('expected-expenses')) {
      tasks.push(apiCall('/expected-expenses').then(setExpectedExpenses));
    }
    if (fetchAll || resources.includes('receivables')) {
      tasks.push(apiCall('/receivables').then(setReceivables));
    }
    if (fetchAll || resources.includes('payables')) {
      tasks.push(apiCall('/payables').then(setPayables));
    }

    return Promise.all(tasks)
      .catch((err) => {
        if (err?.status !== 401) {
          console.error('Error loading finance data:', err);
        }
      })
      .finally(() => {
        if (fetchAll) setLoading(false);
      });
  }, [apiCall]);

  useEffect(() => {
    if (token && user) {
      fetchResources(['all']);

      const socketUrl = BACKEND_ORIGIN || window.location.origin;
      const socket = io(socketUrl, {
        auth: { token },
        transports: ['polling', 'websocket'],
        reconnectionAttempts: 5,
        timeout: 10000
      });

      socket.on('updateData', (payload) => {
        const resources = payload?.resources || ['all'];
        fetchResources(resources);
      });

      return () => {
        socket.disconnect();
      };
    } else {
      setCards([]);
      setMovements([]);
      setExpectedExpenses([]);
      setReceivables([]);
      setPayables([]);
      setClients([]);
      setDocuments([]);
      setBudgets([]);
      setBudgetCardIds([]);
      setLoading(false);
    }
  }, [token, user, fetchResources]);

  // -- CARDS --
  const addCard = async (card) => {
    try {
      const newCard = await apiCall('/cards', { method: 'POST', body: JSON.stringify(card) });
      setCards(prev => [newCard, ...prev]);
      logActivity({ type: ACTIVITY_TYPES.CARD_ADDED, title: 'Card added', description: `${card.bank || card.name || 'Card'}` });
    } catch (e) { console.error(e); }
  };
  const deleteCard = async (id) => {
    try {
      await apiCall(`/cards/${id}`, { method: 'DELETE' });
      const card = cards.find(c => c.id === id);
      setCards(cards.filter(c => c.id !== id));
      if (card) logActivity({ type: ACTIVITY_TYPES.CARD_DELETED, title: 'Card deleted', description: `${card.bank || card.name}` });
    } catch (e) { console.error(e); }
  };
  const toggleCardStatus = async (id) => {
    const target = cards.find(c => c.id === id);
    if (!target) return;
    const nextActive = target.isActive === false ? true : false;
    setCards(prev => prev.map(c => c.id === id ? { ...c, isActive: nextActive } : c));
    try {
      const updated = await apiCall(`/cards/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ isActive: nextActive })
      });
      setCards(prev => prev.map(c => c.id === id ? { ...c, ...updated } : c));
      logActivity({
        type: ACTIVITY_TYPES.CARD_TOGGLED,
        title: nextActive ? 'Card reactivated' : 'Card deactivated',
        description: `${target.bank || target.name}`
      });
    } catch (e) {
      console.error('Error toggling card status:', e);
    }
  };

  // -- MOVEMENTS --
  const addMovement = async (movement) => {
    try {
      if (movement.type === 'EXPENSE' || movement.type === 'expense') {
        const card = cards.find(c => c.id === movement.cardId);
        if (!card || Number(card.balance) < Number(movement.amount)) {
          return { success: false, error: 'Insufficient funds on the card.' };
        }
      }
      const mov = await apiCall('/movements', { 
        method: 'POST', 
        body: JSON.stringify({ ...movement, type: movement.type.toUpperCase() }) 
      });
      setMovements(prev => [mov, ...prev]);
      if (mov.card) {
        setCards(prev => prev.map(c => c.id === mov.card.id ? { ...c, ...mov.card } : c));
      } else {
        const updatedCards = await apiCall('/cards');
        setCards(updatedCards);
      }

      const card = mov.card || cards.find(c => c.id === movement.cardId);
      logActivity({
        type: ACTIVITY_TYPES.MOVEMENT_ADDED,
        title: movement.type === 'income' || movement.type === 'INCOME' ? 'Income recorded' : 'Expense recorded',
        description: `${movement.description || movement.category} — $${Number(movement.amount).toFixed(2)} (${card?.name ?? '?'})`
      });
      return { success: true };
    } catch (e) { console.error(e); return { success: false, error: e.message }; }
  };

  const transferBetweenCards = async (sourceId, targetId, amount, description = 'Transferencia') => {
    try {
      const res = await apiCall('/movements/transfer', {
        method: 'POST',
        body: JSON.stringify({
          sourceCardId: sourceId,
          targetCardId: targetId,
          amount,
          description
        })
      });
      if (Array.isArray(res.movements)) {
        setMovements(prev => [...res.movements, ...prev]);
      }
      if (Array.isArray(res.cards)) {
        const cardMap = new Map(res.cards.map(c => [c.id, c]));
        setCards(prev => prev.map(c => cardMap.get(c.id) || c));
      }
      const src = cards.find(c => c.id === sourceId);
      const tgt = cards.find(c => c.id === targetId);
      logActivity({
        type: ACTIVITY_TYPES.TRANSFER,
        title: 'Transfer completed',
        description: `$${Number(amount).toFixed(2)} from ${src?.name ?? '?'} to ${tgt?.name ?? '?'}`
      });
      return { success: true };
    } catch (e) {
      console.error(e);
      return { success: false, error: e.message };
    }
  };

  const deleteMovement = async (id) => {
    try {
      await apiCall(`/movements/${id}`, { method: 'DELETE' });
      setMovements(prev => prev.filter(m => m.id !== id));
      const updatedCards = await apiCall('/cards');
      setCards(updatedCards);
      return { success: true };
    } catch (e) {
      console.error('Error deleting movement:', e);
      return { success: false, error: e.message };
    }
  };

  // -- CLIENTS --
  const addClient = async (client) => {
    try {
      const c = await apiCall('/clients', { method: 'POST', body: JSON.stringify(client) });
      setClients([c, ...clients]);
    } catch (e) { console.error(e); }
  };
  const updateClient = async (id, updates) => {
    try {
      const c = await apiCall(`/clients/${id}`, { method: 'PUT', body: JSON.stringify(updates) });
      setClients(clients.map(cl => cl.id === id ? c : cl));
    } catch (e) { console.error(e); }
  };
  const deleteClient = async (id) => {
    try {
      await apiCall(`/clients/${id}`, { method: 'DELETE' });
      setClients(clients.filter(c => c.id !== id));
    } catch (e) { console.error(e); }
  };

  // -- BUDGETS --
  const addBudget = async (budget) => {
    try {
      const b = await apiCall('/budgets', { method: 'POST', body: JSON.stringify(budget) });
      setBudgets([b, ...budgets]);
      logActivity({ type: ACTIVITY_TYPES.BUDGET_ADDED, title: 'Budget created', description: `Category: ${budget.category}` });
    } catch (e) { console.error(e); }
  };
  const updateBudget = async (id, updates) => {
    try {
      const b = await apiCall(`/budgets/${id}`, { method: 'PUT', body: JSON.stringify(updates) });
      setBudgets(budgets.map(bgt => bgt.id === id ? b : bgt));
    } catch (e) { console.error(e); }
  };
  const deleteBudget = async (id) => {
    try {
      await apiCall(`/budgets/${id}`, { method: 'DELETE' });
      setBudgets(budgets.filter(b => b.id !== id));
      logActivity({ type: ACTIVITY_TYPES.BUDGET_DELETED, title: 'Budget deleted', description: `ID: ${id}` });
    } catch (e) { console.error(e); }
  };
  const toggleBudgetCard = (id) => {
    setBudgetCardIds(prev => prev.includes(id) ? prev.filter(cId => cId !== id) : [...prev, id]);
  };
  const getBudgetTotalBalance = () => {
    return cards.filter(c => c.isActive !== false && budgetCardIds.includes(c.id)).reduce((acc, card) => acc + Number(card.balance), 0);
  };

  // -- DOCUMENTS --
  const addDocument = async (doc) => {
    try {
      const payload = { ...doc };
      if (doc.url) {
        payload.fileData = doc.url;
        delete payload.url;
      }
      const d = await apiCall('/documents', { method: 'POST', body: JSON.stringify(payload) });
      setDocuments(prev => [d, ...prev]);
      logActivity({ type: ACTIVITY_TYPES.DOCUMENT_ADDED, title: 'Document saved', description: doc.name });
      return d;
    } catch (e) { console.error(e); throw e; }
  };
  const deleteDocument = async (id) => {
    try {
      await apiCall(`/documents/${id}`, { method: 'DELETE' });
      setDocuments(documents.filter(d => d.id !== id));
      logActivity({ type: ACTIVITY_TYPES.DOCUMENT_DELETED, title: 'Document deleted', description: `ID: ${id}` });
    } catch (e) { console.error(e); }
  };
  const updateDocument = async (id, updates) => {
    try {
      const payload = { ...updates };
      if (updates.url) {
        payload.fileData = updates.url;
        delete payload.url;
      }
      const updated = await apiCall(`/documents/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      setDocuments(prev => prev.map(d => d.id === id ? { ...d, ...updated } : d));
      return updated;
    } catch (e) {
      console.error('Error updating document:', e);
      throw e;
    }
  };

  const startEditingInvoice = (doc) => {
    if (!doc) return;
    setEditingInvoice({
      docId: doc.id,
      name: doc.name,
      data: doc.invoiceData || null,
      fileUrl: doc.fileUrl
    });
  };

  const clearEditingInvoice = () => {
    setEditingInvoice(null);
  };

  // -- EXPECTED EXPENSES --
  const addExpectedExpense = async (expense) => {
    try {
      const e = await apiCall('/expected-expenses', { method: 'POST', body: JSON.stringify(expense) });
      setExpectedExpenses([...expectedExpenses, e]);
    } catch (e) { console.error(e); }
  };
  const deleteExpectedExpense = async (id) => {
    try {
      await apiCall(`/expected-expenses/${id}`, { method: 'DELETE' });
      setExpectedExpenses(expectedExpenses.filter(e => e.id !== id));
    } catch (e) { console.error(e); }
  };
  const payExpectedExpense = async (id, cardId) => {
    try {
      const expense = expectedExpenses.find(e => e.id === id);
      if (!expense) return { success: false, error: 'Expected expense not found.' };
      const res = await apiCall(`/expected-expenses/${id}/pay`, {
        method: 'PUT',
        body: JSON.stringify({ cardId })
      });
      setExpectedExpenses(prev => prev.map(ex => ex.id === id ? res : ex));
      if (res.movement) setMovements(prev => [res.movement, ...prev]);
      if (res.card) setCards(prev => prev.map(c => c.id === res.card.id ? { ...c, ...res.card } : c));
      logActivity({
        type: ACTIVITY_TYPES.MOVEMENT_ADDED,
        title: 'Expense recorded',
        description: `Payment Made: ${expense.description} — $${Number(expense.amount).toFixed(2)}`
      });
      return { success: true };
    } catch (e) { console.error(e); return { success: false, error: e.message }; }
  };

  // -- RECEIVABLES --
  const addReceivable = async (item) => {
    try {
      const r = await apiCall('/receivables', { method: 'POST', body: JSON.stringify(item) });
      setReceivables(prev => [r, ...prev]);
    } catch (e) { console.error(e); }
  };
  const deleteReceivable = async (id) => {
    try {
      await apiCall(`/receivables/${id}`, { method: 'DELETE' });
      setReceivables(prev => prev.filter(r => r.id !== id));
    } catch (e) { console.error(e); }
  };
  const collectReceivable = async (id, cardId) => {
    try {
      const rec = receivables.find(r => r.id === id);
      if (!rec) return { success: false, error: 'Not found.' };
      const res = await apiCall(`/receivables/${id}/collect`, {
        method: 'PUT',
        body: JSON.stringify({ cardId })
      });
      setReceivables(prev => prev.map(item => item.id === id ? res : item));
      if (res.movement) setMovements(prev => [res.movement, ...prev]);
      if (res.card) setCards(prev => prev.map(c => c.id === res.card.id ? { ...c, ...res.card } : c));
      logActivity({
        type: ACTIVITY_TYPES.MOVEMENT_ADDED,
        title: 'Income recorded',
        description: `Collection: ${rec.description || rec.clientName} — $${Number(rec.amount).toFixed(2)}`
      });
      return { success: true };
    } catch (e) { console.error(e); return { success: false, error: e.message }; }
  };

  // -- PAYABLES --
  const addPayable = async (item) => {
    try {
      const p = await apiCall('/payables', { method: 'POST', body: JSON.stringify(item) });
      setPayables(prev => [p, ...prev]);
    } catch (e) { console.error(e); }
  };
  const deletePayable = async (id) => {
    try {
      await apiCall(`/payables/${id}`, { method: 'DELETE' });
      setPayables(prev => prev.filter(p => p.id !== id));
    } catch (e) { console.error(e); }
  };
  const payPayable = async (id, cardId) => {
    try {
      const pay = payables.find(p => p.id === id);
      if (!pay) return { success: false, error: 'Not found.' };
      const res = await apiCall(`/payables/${id}/pay`, {
        method: 'PUT',
        body: JSON.stringify({ cardId })
      });
      setPayables(prev => prev.map(item => item.id === id ? res : item));
      if (res.movement) setMovements(prev => [res.movement, ...prev]);
      if (res.card) setCards(prev => prev.map(c => c.id === res.card.id ? { ...c, ...res.card } : c));
      logActivity({
        type: ACTIVITY_TYPES.MOVEMENT_ADDED,
        title: 'Expense recorded',
        description: `Payment: ${pay.description || pay.providerName} — $${Number(pay.amount).toFixed(2)}`
      });
      return { success: true };
    } catch (e) { console.error(e); return { success: false, error: e.message }; }
  };

  const getTotalBalance = () => {
    return cards.filter(c => c.isActive !== false).reduce((acc, card) => acc + Number(card.balance), 0);
  };

  return (
    <FinanceContext.Provider value={{
      cards, addCard, deleteCard, toggleCardStatus,
      movements, addMovement, deleteMovement, transferBetweenCards,
      expectedExpenses, addExpectedExpense, payExpectedExpense, deleteExpectedExpense,
      receivables, addReceivable, deleteReceivable, collectReceivable,
      payables, addPayable, deletePayable, payPayable,
      documents, addDocument, deleteDocument, updateDocument,
      editingInvoice, startEditingInvoice, clearEditingInvoice,
      budgets, addBudget, updateBudget, deleteBudget,
      budgetCardIds, toggleBudgetCard, getBudgetTotalBalance,
      clients, addClient, deleteClient, updateClient,
      getTotalBalance
    }}>
      {!loading && children}
    </FinanceContext.Provider>
  );
}

export const useFinance = () => {
  const context = useContext(FinanceContext);
  if (!context) {
    throw new Error('useFinance must be used within a FinanceProvider');
  }
  return context;
};
