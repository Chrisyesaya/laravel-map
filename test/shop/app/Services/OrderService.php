<?php
namespace App\Services;

use App\Events\OrderPlaced;
use App\Exceptions\OutOfStock;
use App\Jobs\SendInvoice;
use App\Models\{Coupon, Order, Product, User};
use Illuminate\Support\Facades\DB;

class OrderService
{
    public function place(User $user, array $data): Order
    {
        $order = DB::transaction(function () use ($user, $data) {
            $total = 0;
            $lines = [];

            foreach ($data['items'] as $line) {
                $product = Product::lockForUpdate()->findOrFail($line['product_id']);

                if ($product->stock < $line['quantity']) {
                    throw new OutOfStock($product);
                }

                $product->decrement('stock', $line['quantity']);
                $total += $product->price * $line['quantity'];
                $lines[] = ['product_id' => $product->id, 'quantity' => $line['quantity'], 'price' => $product->price];
            }

            $coupon = $this->coupon($data['coupon'] ?? null);

            $order = Order::create([
                'user_id' => $user->id,
                'status' => 'pending',
                'total' => $total,
                'coupon_id' => $coupon?->id,
            ]);
            $order->items()->createMany($lines);

            return $order;
        });

        SendInvoice::dispatch($order)->afterCommit();
        event(new OrderPlaced($order));

        return $order;
    }

    private function coupon(?string $code): ?Coupon
    {
        if ($code === null) {
            return null;
        }

        $coupon = Coupon::where('code', $code)->first();
        $coupon?->increment('used');

        return $coupon;
    }
}
