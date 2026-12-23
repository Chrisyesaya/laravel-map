<?php
namespace App\Observers;

use App\Models\ActivityLog;
use App\Models\Product;

class ProductObserver
{
    public function created(Product $product): void
    {
        $this->log($product, 'created');
    }

    public function deleted(Product $product): void
    {
        $this->log($product, 'deleted');
    }

    private function log(Product $product, string $action): void
    {
        ActivityLog::create(['subject_type' => Product::class, 'subject_id' => $product->id, 'action' => $action]);
    }
}
