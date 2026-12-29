<?php
namespace App\Services;

use App\Models\Invoice;
use App\Models\Medicine;
use App\Models\StockMove;
use App\Models\Visit;
use Illuminate\Support\Facades\DB;

class VisitService
{
    public function plan(array $data): Visit
    {
        $busy = Visit::where('vet_id', $data['vet_id'])->where('starts_at', $data['starts_at'])->exists();
        abort_if($busy, 422, 'The vet is busy.');

        $visit = Visit::create($data + ['status' => 'planned']);

        return $visit->load('vet:id,name');
    }

    public function finish(Visit $visit, array $treatments): Invoice
    {
        return DB::transaction(function () use ($visit, $treatments) {
            $total = 0;

            foreach ($treatments as $row) {
                $medicine = Medicine::lockForUpdate()->findOrFail($row['medicine_id']);
                abort_if($medicine->stock < $row['quantity'], 409);
                $medicine->decrement('stock', $row['quantity']);

                StockMove::create(['medicine_id' => $medicine->id, 'visit_id' => $visit->id, 'amount' => -$row['quantity'], 'kind' => 'use']);

                $visit->treatments()->create([
                    'medicine_id' => $medicine->id,
                    'description' => $row['description'],
                    'quantity' => $row['quantity'],
                    'price' => $medicine->unit_price,
                ]);
                $total += $medicine->unit_price * $row['quantity'];
            }

            $visit->update(['status' => 'done']);

            return $this->invoice($visit, $total);
        });
    }

    private function invoice(Visit $visit, float $total): Invoice
    {
        return $visit->invoice()->create([
            'number' => 'INV-'.$visit->id,
            'total' => $total,
            'status' => 'open',
            'issued_on' => today(),
        ]);
    }
}
