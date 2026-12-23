<?php
namespace App\Repositories;

use App\Contracts\SalesRepository;
use App\Models\Order;
use App\Models\User;

class EloquentSales implements SalesRepository
{
    public function totalSince($date): float
    {
        return Order::where('status', 'paid')->where('created_at', '>=', $date)->sum('total');
    }

    public function customers()
    {
        return User::whereHas('orders', fn ($q) => $q->where('status', 'paid'))->pluck('email');
    }
}
