import { SIN_ANULADAS } from '../utils/historyFilters.js';

export const checkOrderExists = async (req, res) => {
  const { formattedOrder } = req.params;

  try {
    const exists = await req.db.History.exists({ orderNumber: formattedOrder, ...SIN_ANULADAS });
    res.json({ exists: !!exists });
  } catch (error) {
    res.status(500).json({ message: 'Error al verificar número de orden', error });
  }
};
