-- Receipts by month.
/* Two
   lines. */
SELECT r.id, count(*) AS "items", 'it''s -- fine' AS note
from receipts r
LEFT JOIN items i ON i.receipt_id = r.id
where r.total > 19.5 and r.order is not null;
