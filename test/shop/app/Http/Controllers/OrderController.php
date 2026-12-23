<?php
namespace App\Http\Controllers;

use App\Http\Requests\StoreOrderRequest;
use App\Models\Order;
use App\Services\OrderService;
use Illuminate\Http\Request;

class OrderController extends Controller
{
    public function __construct(private OrderService $service)
    {
    }

    public function index(Request $request)
    {
        return $request->user()->orders()->with('items.product')->latest()->get();
    }

    public function store(StoreOrderRequest $request)
    {
        $order = $this->service->place($request->user(), $request->validated());

        return response()->json($order->load('items'), 201);
    }

    public function show(Order $order)
    {
        $this->authorize('view', $order);

        return $order->load('items.product', 'user:id,name');
    }

    public function pay(Order $order)
    {
        if ($order->status !== 'pending') {
            return response()->json(['message' => 'Already handled'], 409);
        }

        $order->status = 'paid';
        $order->paid_at = now();
        $order->save();
        $order->user->increment('points', 10);

        return $order;
    }

    public function destroy(Order $order)
    {
        abort_if($order->status === 'paid', 422);

        foreach ($order->items as $item) {
            $item->product->increment('stock', $item->quantity);
        }

        $order->delete();
    }
}
