<?php
namespace App\Http\Controllers;

use Illuminate\Support\Facades\DB;

class ReportController extends Controller
{
    public function top()
    {
        return DB::select('select p.name, sum(i.quantity) as sold from order_items i join products p on p.id = i.product_id group by p.name');
    }

    public function any(string $table)
    {
        return DB::table($table)->limit(10)->get();
    }
}
