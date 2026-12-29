<?php
namespace App\Services;

use App\Models\Invoice;

/** Puts a query together in several methods. */
class InvoiceQuery
{
    private $query;

    public function build(array $filters)
    {
        $this->query = Invoice::query()
            ->join('visits', 'visits.id', '=', 'invoices.visit_id')
            ->join('pets', 'pets.id', '=', 'visits.pet_id')
            ->select('invoices.id', 'invoices.number', 'invoices.total', 'pets.name as pet');

        $this->filter($filters);
        $this->sort($filters['sort'] ?? 'newest');

        return $this->query;
    }

    private function filter(array $filters): void
    {
        if (isset($filters['status'])) {
            $this->query->whereIn('invoices.status', (array) $filters['status']);
        }
        if (isset($filters['owner'])) {
            $this->query->where('pets.owner_id', $filters['owner']);
        }
    }

    private function sort(string $by): void
    {
        match ($by) {
            'total' => $this->query->orderByDesc('invoices.total'),
            default => $this->query->orderByDesc('invoices.issued_on'),
        };
    }
}
