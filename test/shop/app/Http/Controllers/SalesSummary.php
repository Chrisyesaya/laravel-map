<?php
namespace App\Http\Controllers;

use App\Contracts\SalesRepository;

class SalesSummary extends Controller
{
    public function __invoke(SalesRepository $sales)
    {
        return ['total' => $sales->totalSince(now()->subMonth()), 'customers' => $sales->customers()];
    }
}
