<?php
namespace App\Http\Controllers;

use App\Models\Invoice;
use App\Services\InvoiceQuery;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class InvoiceController extends Controller
{
    public function __construct(private InvoiceQuery $invoices)
    {
    }

    public function index(Request $request)
    {
        return $this->invoices->build($request->all())->paginate();
    }

    /** The owner is only used to filter, so nothing of it is sent. The visit is, with all its columns. */
    public function late()
    {
        return Invoice::unpaid()
            ->where('issued_on', '<', now()->subDays(30))
            ->whereHas('visit.pet.owner', fn ($q) => $q->whereNotNull('email'))
            ->with('visit.pet:id,name')
            ->get(['id', 'visit_id', 'number', 'total', 'paid_total']);
    }

    public function pay(Request $request, Invoice $invoice)
    {
        DB::beginTransaction();
        try {
            $invoice->payments()->create($request->only('amount', 'method'));
            $invoice->increment('paid_total', $request->input('amount'));
            if ($invoice->paid_total >= $invoice->total) {
                $invoice->status = 'paid';
                $invoice->save();
            }
            DB::commit();
        } catch (\Throwable $e) {
            DB::rollBack();
            throw $e;
        }

        return $invoice->payments()->sum('amount');
    }
}
