<?php
namespace App\Listeners;

use App\Events\OrderPlaced;

class AwardPoints
{
    public function handle(OrderPlaced $event): void
    {
        $event->order->user->increment('points');
    }
}
